// boa-ray's renderer prepared while a person works, and kept: the first render of a scene would otherwise spend its wait reading and
// uploading the scene and compiling boa-ray's kernel for its features. So when a scene opens, boa-ray's GPU renderer is made for it in
// its own worker (its kernel compiled apart from the views), one pass traced at a small size, and kept; edits reach it as they reach
// a renderer that is rendering (one that needs another kernel compiles it apart too, so a fog or a map added is compiled for before
// anyone renders); Render takes it, sets its size and passes, and gives it back when the render ends. Only when boa-ray is the
// renderer and the tab has WebGPU; let go when another scene opens.
import type { BoaRayRenderer } from "@boxofapps/ray-wasm";
import { prepareBoaRay } from "@3js-studio/renderers/boa-ray";
import { changesOnlyNotes } from "@3js-studio/scene";
import { ref, watch } from "vue";

import { programRenders } from "../program/program.ts";
import { materialsSettled } from "../settled.ts";
import { model, viewports } from "../studio.ts";
import { codeMapsCompiled, heardFromRay, LATE_NOTE, SMALL, usesCodeMaps } from "./codeMapsInRay.ts";
import { boaRayInput, productionRenderer, withVolumeFiles } from "./render.ts";
import type { Vrscene } from "./vrscene.ts";
import { SceneSender } from "./vrsceneEdit.ts";

/** Where the kept renderer stands, for the frame window and the page tools. */
export const warmState = ref<{ phase: "idle" | "waiting" | "preparing" | "ready" | "rendering" | "refused" | "off"; ms?: number; reason?: string; made?: number; updated?: number }>({ phase: "idle" });
/** A render waits for the renderer being prepared: the frame window says it is preparing the renderer. */
export const renderWaits = ref(false);

/** An edit boa-ray is still taking after a moment: one that needs another kernel, compiled apart, the scene before it going on meanwhile. */
export const changing = ref(false);
let pendingEdits = 0;
/** Follows a renderer's update: `changing` while it takes longer than half a second, for the frame window to say why it waits. */
export async function edited<T>(update: Promise<T>): Promise<T> {
  pendingEdits++;
  const late = window.setTimeout(() => (changing.value = pendingEdits > 0), 500);
  try {
    return await update;
  } finally {
    window.clearTimeout(late);
    if (--pendingEdits === 0) changing.value = false;
  }
}

interface Kept {
  made: BoaRayRenderer;
  sender: SceneSender;
  maxDepth: number;
}
let kept: Kept | null = null;
/** The kept renderer while a render has it. */
let lent: Kept | null = null;
/** The work under way on it (preparing, or an edit), one at a time. */
let busy: Promise<void> = Promise.resolve();
let abort: AbortController | null = null;
let timer = 0;
/** The GPU refused this scene: not asked again until another scene opens. */
let refusedScene = false;
let made = 0;
let updated = 0;

/** Why a renderer may not be kept now, or "" when it may. */
function notNow(): string {
  if (productionRenderer.value !== "boa-ray") return "the renderer isn't boa-ray";
  if (programRenders.value) return "the local program renders";
  if (typeof navigator === "undefined" || !navigator.gpu) return "this tab has no WebGPU";
  return "";
}

function letGo() {
  abort?.abort();
  abort = null;
  kept?.made.dispose();
  kept = null;
}

const state = (phase: (typeof warmState.value)["phase"], more: Partial<typeof warmState.value> = {}) => (warmState.value = { phase, made, updated, ...more });

/** Brings the kept renderer to the scene as it is: an edit, or a new renderer when none fits (none yet, or another depth of bounces). */
async function sync(): Promise<void> {
  const not = notNow();
  if (not) {
    letGo();
    return void state("off", { reason: not });
  }
  // A render has it: the edits go to it when it comes back. Let go for the tab being hidden or memory: not until that passes.
  if (lent || away) return;
  if (shading) return void state(kept ? "ready" : "off", kept ? {} : { reason: SHADING });
  if (!Object.keys(model.doc.nodes).length) return letGo();
  // Its images first: a map still on its placeholder would be written without, and the renderer prepared without its maps.
  await materialsSettled(30_000);
  if (lent || away) return;
  if (shading) return void state(kept ? "ready" : "off", kept ? {} : { reason: SHADING });
  const input = await boaRayInput(SMALL);
  if (!input.written.nodes.length) return letGo();
  if (lent) return;
  if (kept && kept.maxDepth === input.maxDepth) {
    const written = await withVolumeFiles(input.written, kept.sender);
    const { edit, accepted } = kept.sender.edit(written);
    kept.made.guides = input.guides;
    aheadOfCodeMaps(kept);
    if (!edit.plugins.trim() && !edit.removed.length && !edit.files.length) return void state("ready");
    // An edit that needs another kernel waits here while boa-ray compiles it apart from the views.
    state("preparing");
    await edited(kept.made.update(edit)).then(accepted);
    if (kept) heardFromRay(kept.made.scene.problems, input.written);
    updated++;
    return void state("ready");
  }
  letGo();
  if (refusedScene) return void state("refused");
  const sender = new SceneSender();
  const whole = sender.whole(await withVolumeFiles(input.written, sender));
  abort = new AbortController();
  state("preparing");
  const p = await prepareBoaRay(whole.text, whole.files, { guides: input.guides, maxDepth: input.maxDepth, signal: abort.signal });
  abort = null;
  if (p.state === "ready") {
    made++;
    kept = { made: p.renderer, sender, maxDepth: input.maxDepth };
    heardFromRay(p.renderer.scene.problems, input.written);
    aheadOfCodeMaps(kept);
    return void state("ready", { ms: p.ms });
  }
  if (p.state === "refused" && /memory/i.test(p.reason ?? "")) return memoryShort("boa-ray ran out of memory preparing the scene");
  if (p.state === "refused") refusedScene = true;
  state(p.state === "refused" ? "refused" : "idle", { ms: p.ms, reason: p.reason });
}

/**
 * What a scene's first code map needs of boa-ray, compiled as soon as the scene has one, wired or not: it takes half a minute, which
 * a person writing the function then doesn't wait. Nothing to do where the scene draws one already; never asked of a scene without.
 */
function aheadOfCodeMaps(k: Kept) {
  if (usesCodeMaps()) void k.made.prepareCodeMaps().catch(() => undefined);
}

/** One at a time, after edits have settled for a moment, so a run of edits makes one change. */
function soon(ms = 2000) {
  window.clearTimeout(timer);
  if (shading) return;
  // With a render it is that render's until it comes back.
  if (!lent && warmState.value.phase !== "preparing") state("waiting");
  timer = window.setTimeout(() => {
    busy = busy.then(sync).catch((error: unknown) => void state("idle", { reason: error instanceof Error ? error.message : String(error) }));
  }, ms);
}

/**
 * The kept renderer for a render, if there is one that fits (the same depth of bounces): brought up to the scene the render wrote,
 * at its size and to its passes, once its code maps are compiled (`note`: they weren't). Waits for one being prepared, saying so in
 * the frame window. Null: the render makes its own, or is no longer `wanted`.
 */
export async function takeWarm(written: Vrscene, size: { width: number; height: number }, passes: number, maxDepth: number, guides: boolean, wanted: () => boolean): Promise<{ made: BoaRayRenderer; sender: SceneSender; note: string } | null> {
  window.clearTimeout(timer);
  renderWaits.value = warmState.value.phase === "preparing";
  // One render at a time takes it: one started as another is stopped waits for that one to let go.
  const taken = busy.then(() => take(written, size, passes, maxDepth, guides, wanted));
  busy = taken.then(() => undefined, () => undefined);
  try {
    return await taken;
  } finally {
    renderWaits.value = false;
  }
}

async function take(written: Vrscene, size: { width: number; height: number }, passes: number, maxDepth: number, guides: boolean, wanted: () => boolean): Promise<{ made: BoaRayRenderer; sender: SceneSender; note: string } | null> {
  renderWaits.value = false;
  const k = kept;
  if (!k || k.maxDepth !== maxDepth || !wanted()) return null;
  kept = null;
  lent = k;
  state("rendering");
  const { edit, accepted } = k.sender.edit(await withVolumeFiles(written, k.sender));
  if (edit.plugins.trim() || edit.removed.length || edit.files.length) await edited(k.made.update(edit)).then(accepted);
  k.made.guides = guides;
  const compiled = await codeMapsCompiled(k.made, size, wanted);
  if (compiled === "left") {
    // Stopped: kept again as it is, still at its small size.
    lent = null;
    kept = k;
    state("ready");
    soon(500);
    return null;
  }
  await k.made.setResolution(size.width, size.height);
  k.made.setPasses(passes);
  return { made: k.made, sender: k.sender, note: compiled === "late" ? LATE_NOTE : "" };
}

/** A render done with the renderer it took: kept again (stopped), unless it failed. Answers whether it was the kept one. */
export function giveBack(made: BoaRayRenderer, ok: boolean): boolean {
  if (!lent || lent.made !== made) return false;
  const k = lent;
  lent = null;
  if (!ok) {
    made.dispose();
    state("idle");
    return true;
  }
  made.stop();
  kept = k;
  state("ready");
  // Back to the small size and one pass between renders, and any edits made meanwhile.
  busy = busy.then(() => made.setResolution(SMALL.width, SMALL.height).then(() => made.setPasses(1))).catch(() => undefined);
  soon(500);
  return true;
}

const SHADING = "ActiveShade has the GPU";
/** boa-ray traces a view: two of it made at once take twice the memory and twice the wait. */
let shading = false;
/** ActiveShade begins with boa-ray: nothing is prepared beside it, and edits wait for its end; what is ready stays for a Render. */
export function shadeBegins(): void {
  shading = true;
  window.clearTimeout(timer);
  if (warmState.value.phase === "waiting") state(kept ? "ready" : "off", kept ? {} : { reason: SHADING });
}
export function shadeEnds(): void {
  if (!shading) return;
  shading = false;
  soon();
}
/** The GPU has no memory left for a renderer someone waits for: the one kept, or being prepared, is let go. Whether there was one. */
export async function makeRoom(): Promise<boolean> {
  const preparing = !!abort;
  abort?.abort();
  if (preparing) await busy;
  if (lent || (!kept && !preparing)) return false;
  letGo();
  state("off", { reason: "let go: the GPU's memory was needed" });
  // Its worker has ended; the card has the memory back a moment later.
  await new Promise((done) => setTimeout(done, 500));
  return true;
}

/** How long the tab may be hidden before the kept renderer is let go: a person away for a few minutes gets the GPU's memory back. */
const HIDDEN_FOR_MS = 3 * 60_000;
/** Why the kept renderer was let go, so it is prepared again when that passes. */
let away: "" | "hidden" | "memory" = "";
let hiddenTimer = 0;

/**
 * Memory is short when the GPU says it is (a GPUOutOfMemoryError on the views' device, or boa-ray's renderer failing for memory),
 * or when the page's JavaScript heap passes 80 % of its limit (Chrome's performance.memory). WebGPU says nothing of the memory a
 * device has left, so the GPU's own refusal is the measure there. The renderer is let go then, and prepared again once the heap is
 * back under 60 % with no refusal for a minute, or when another scene opens.
 */
let refusedAt = 0;
function memoryShort(why: string) {
  refusedAt = performance.now();
  if (lent || away === "memory") return;
  away = "memory";
  window.clearTimeout(timer);
  letGo();
  state("off", { reason: `let go: ${why}` });
}
const heapShare = () => {
  const m = (performance as unknown as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  return m ? m.usedJSHeapSize / m.jsHeapSizeLimit : 0;
};

/** Starts following the scene: a scene opened prepares a renderer; an edit to what it holds reaches the kept one once it settles. */
export function startWarming(): void {
  // Hidden for a few minutes: let go. Shown again: prepared again.
  document.addEventListener("visibilitychange", () => {
    window.clearTimeout(hiddenTimer);
    if (document.visibilityState === "hidden") {
      hiddenTimer = window.setTimeout(() => {
        if (lent || !kept) return;
        away = "hidden";
        window.clearTimeout(timer);
        letGo();
        state("off", { reason: "let go: the tab was hidden" });
      }, HIDDEN_FOR_MS);
    } else if (away === "hidden") {
      away = "";
      soon(500);
    }
  });
  // The local program renders from now on, or no longer.
  watch(programRenders, () => soon(500));
  // The views' device refusing for memory, once three has made it.
  const watched = new WeakSet<GPUDevice>();
  const watchDevice = () => {
    const device = (viewports.value?.renderer as unknown as { backend?: { device?: GPUDevice } } | undefined)?.backend?.device;
    if (!device || watched.has(device)) return;
    watched.add(device);
    device.addEventListener("uncapturederror", (e) => {
      if ((e as GPUUncapturedErrorEvent).error instanceof GPUOutOfMemoryError) memoryShort("the GPU is out of memory");
    });
  };
  watchDevice();
  // The page's heap, every ten seconds.
  window.setInterval(() => {
    watchDevice();
    const share = heapShare();
    if (share > 0.8) memoryShort(`the page's memory is ${Math.round(share * 100)} % full`);
    else if (away === "memory" && share < 0.6 && performance.now() - refusedAt > 60_000) {
      away = "";
      soon(500);
    }
  }, 10_000);

  model.onChange((changes, cause) => {
    if (cause === "load") {
      // Another scene: what was kept goes, and the one being prepared as soon as boa-ray answers.
      letGo();
      refusedScene = false;
      // Away for memory, a new scene is prepared again: the last one's memory is let go with it.
      if (away === "memory" && heapShare() < 0.8) away = "";
      return soon(500);
    }
    // Notes and the time change nothing a renderer holds.
    if (changesOnlyNotes(model.doc, changes) || (changes.length && changes.every((c) => c.path.startsWith("scene/animation")))) return;
    soon();
  });
  soon(500);
}
