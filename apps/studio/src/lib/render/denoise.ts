// boa-ray's denoiser on the render as it refines: Open Image Denoise's network (@boxofapps/ray-wasm/denoise),
// fed the filtered colour with boa-ray's albedo and normal guides, as V-Ray's denoiser and
// `boa-ray render --denoise` do. It runs on oidn-webgpu (WebGPU, about 36 ms a frame at 800 × 600), which boa-ray
// measured against native OIDN. Fast is OIDN's small network
// (1.8 MB of .tza weights), High its large one (7.7 MB); each loads on first use. A pass that completes while
// the network runs is picked up by the next run. ActiveShade's last result stays up through its edits and camera moves until
// the next one: the raw picture between two of them flickers. ActiveShade on the GPU doesn't come here: boa-ray denoises its
// pictures itself, where it traces them (`denoiseFor`).
import { denoiseThere, pageDenoiser } from "@3js-studio/renderers/boa-ray";
import type { BoaRayFrame, BoaRayRenderer } from "@boxofapps/ray-wasm";
import { useLocalStorage } from "@vueuse/core";
import { reactive, shallowRef, watch } from "vue";

export type DenoiseQuality = "off" | "fast" | "high";

export const denoiseQuality = useLocalStorage<DenoiseQuality>("3js-studio:render-denoise", "off");
/** Show the denoised image (when there is one) or the raw passes, as V-Ray's VFB switches its layers. */
export const showDenoised = useLocalStorage("3js-studio:render-show-denoised", true);
/** The last denoised image: RGB, linear, at the size of the frame it came from, with that frame's alpha. */
export const denoised = shallowRef<{
  width: number;
  height: number;
  passes: number;
  coarse: boolean;
  color: Float32Array;
  alpha: Float32Array;
} | null>(null);
export const denoiseInfo = reactive({ ms: 0, backend: "", busy: false, error: "" });

let working = 0;
/** One more at work, or one less: the page's denoiser and boa-ray's can be at once, a render's end and the next one's start. */
const busy = (by: 1 | -1) => (denoiseInfo.busy = (working += by) > 0);

/** The render whose frames come: a result for an earlier one is dropped. */
let render = 0;
let latest: BoaRayFrame | null = null;
/** The last frame denoised. */
let done: BoaRayFrame | null = null;
/** The networks that have given a picture: loading and compiling one takes a while. */
const ready = new Set<DenoiseQuality>();

/** A new render: the old result no longer fits it. */
export function resetDenoise(): void {
  render++;
  denoised.value = null;
  // And the last frame: a change of quality would otherwise denoise an old boa-ray image over another tracer's.
  latest = done = null;
}

/** Denoises the latest frame, unless that is done. Always ends, and never fails: boa-ray waits for it (`onFrame`). */
async function denoiseLatest(): Promise<void> {
  const quality = denoiseQuality.value;
  // A frame from before the denoiser was switched on has no guides; the next one will.
  const waits = () => latest && latest !== done && latest.passes > 0 && latest.albedo.length > 0;
  if (quality === "off" || !waits()) return;
  const mine = render;
  const current = () => mine === render && quality === denoiseQuality.value;
  busy(1);
  denoiseInfo.error = "";
  try {
    const d = await pageDenoiser(quality);
    // Read now: loading the network took a while.
    const f = latest;
    if (!current() || !f || !waits()) return;
    const t = performance.now();
    const color = await d.run(f.width, f.height, f.color, f.albedo, f.normal);
    const first = !ready.has(quality);
    ready.add(quality);
    if (!current()) return;
    done = f;
    // The first one took long too, and newer raw frames are up: not back to it, on to the latest.
    if (first && latest !== f) return;
    denoiseInfo.ms = Math.round(performance.now() - t);
    denoiseInfo.backend = d.backend;
    denoised.value = { width: f.width, height: f.height, passes: f.passes, coarse: f.coarse, color, alpha: f.alpha };
  } catch (error) {
    // The raw frames again: the last result would stay up whatever the camera does.
    if (current()) denoised.value = null;
    denoiseInfo.error = error instanceof Error ? error.message : String(error);
  } finally {
    busy(-1);
  }
}

/** boa-ray's own denoiser at the quality chosen, for ActiveShade on the GPU. `current`: whether the window is still this renderer's. */
export async function denoiseFor(made: BoaRayRenderer, current: () => boolean): Promise<void> {
  denoiseInfo.error = "";
  busy(1);
  try {
    await denoiseThere(made, () => denoiseQuality.value);
  } catch (error) {
    if (current()) denoiseInfo.error = error instanceof Error ? error.message : String(error);
  } finally {
    busy(-1);
  }
}

/** A frame that boa-ray denoised itself and gave the numbers of: its denoised image as the window shows it, or null. */
export const cleanOf = (f: BoaRayFrame) => (f.denoised && f.clean.length ? { width: f.width, height: f.height, passes: f.passes, coarse: f.coarse, color: f.clean, alpha: f.alpha } : null);
/** The last frame of a render that boa-ray denoised itself: the page denoises it only at another quality, or where boa-ray hadn't. */
export function keepDenoised(f: BoaRayFrame): void {
  const clean = cleanOf(f);
  if (!clean) return void onFrame(f);
  latest = done = f;
  denoised.value = clean;
}

let work = Promise.resolve();

/**
 * Follows the render's frames: studio's render session calls it with each one. The promise, for boa-ray, is of being done with
 * the frame or a newer one: until then it makes a moving view few more, and leaves this the GPU. None while the network loads.
 */
export function onFrame(f: BoaRayFrame): Promise<void> | undefined {
  latest = f;
  if (denoiseQuality.value === "off") return;
  work = work.then(denoiseLatest);
  return ready.has(denoiseQuality.value) ? work : undefined;
}

watch(denoiseQuality, (quality) => {
  denoised.value = done = null;
  // Choosing a quality is asking to see it.
  if (quality !== "off") showDenoised.value = true;
  work = work.then(denoiseLatest);
});
