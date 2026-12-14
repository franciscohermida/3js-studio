// boa-ray's denoiser on the render as it refines: Open Image Denoise's network (@boxofapps/ray-wasm/denoise),
// fed the filtered colour with boa-ray's albedo and normal guides, as V-Ray's denoiser and
// `boa-ray render --denoise` do. It runs on oidn-webgpu (WebGPU, about 36 ms a frame at 800 × 600), or,
// without WebGPU, on ONNX Runtime's wasm build in its own worker (seconds a frame); boa-ray measured
// both against native OIDN. Fast is OIDN's small network
// (1.8 MB of .tza weights), High its large one (7.7 MB); each loads on first use. A pass that completes while
// the network runs is picked up by the next run; an edit or a camera move drops the old result.
import type { Denoiser } from "@boxofapps/ray-wasm/denoise";
import type { BoaRayFrame } from "@boxofapps/ray-wasm";
import { useLocalStorage } from "@vueuse/core";
import { reactive, shallowRef, watch } from "vue";

export type DenoiseQuality = "off" | "fast" | "high";

export const denoiseQuality = useLocalStorage<DenoiseQuality>("3js-studio:render-denoise", "off");
/** Show the denoised image (when there is one) or the raw passes, as V-Ray's VFB switches its layers. */
export const showDenoised = useLocalStorage("3js-studio:render-show-denoised", true);
/** The last denoised image: RGB, linear, at the size of the frame it came from. */
export const denoised = shallowRef<{
  width: number;
  height: number;
  passes: number;
  color: Float32Array;
} | null>(null);
export const denoiseInfo = reactive({ ms: 0, backend: "", busy: false, error: "" });

const denoisers = new Map<"fast" | "high", Promise<Denoiser>>();

function denoiser(quality: "fast" | "high"): Promise<Denoiser> {
  let d = denoisers.get(quality);
  if (!d) {
    d = (async () => {
      // Only for machines without WebGPU: oidn-webgpu runs everywhere else. The wasm-only build: the
      // default one carries ONNX Runtime's WebGPU backend too, a 28 MB file over Workers' 25 MiB
      // limit on a static asset.
      const ort = await import("onnxruntime-web/wasm");
      // The wasm fallback runs in its own worker, not on the page's thread.
      ort.env.wasm.proxy = true;
      const url =
        quality === "high"
          ? (await import("@boxofapps/ray-wasm/models/oidn-rt-hdr-calb-cnrm-large.tza?url")).default
          : (await import("@boxofapps/ray-wasm/models/oidn-rt-hdr-calb-cnrm.tza?url")).default;
      const model = new Uint8Array(await (await fetch(url)).arrayBuffer());
      const { createDenoiser } = await import("@boxofapps/ray-wasm/denoise");
      return createDenoiser(ort, model);
    })();
    denoisers.set(quality, d);
    d.catch(() => denoisers.delete(quality));
  }
  return d;
}

let image = 0;
let latest: BoaRayFrame | null = null;

/** A new image began (an edit, a camera move, a new render): the old result no longer fits it. */
export function resetDenoise(): void {
  image++;
  denoised.value = null;
  // And the last frame: a change of quality would otherwise denoise an old boa-ray image over another tracer's.
  latest = null;
}

async function run() {
  const quality = denoiseQuality.value;
  const f = latest;
  // A frame from before the denoiser was switched on has no guides; the next one will.
  if (quality === "off" || denoiseInfo.busy || !f || f.coarse || !f.passes || !f.albedo.length) return;
  if (denoised.value && denoised.value.passes >= f.passes) return;
  const mine = image;
  denoiseInfo.busy = true;
  denoiseInfo.error = "";
  try {
    const d = await denoiser(quality);
    if (mine !== image || quality !== denoiseQuality.value) return;
    const t = performance.now();
    const color = await d.run(f.width, f.height, f.color, f.albedo, f.normal);
    if (mine !== image || quality !== denoiseQuality.value) return;
    denoiseInfo.ms = Math.round(performance.now() - t);
    denoiseInfo.backend = d.backend;
    denoised.value = { width: f.width, height: f.height, passes: f.passes, color };
  } catch (error) {
    denoiseInfo.error = error instanceof Error ? error.message : String(error);
  } finally {
    denoiseInfo.busy = false;
  }
  // Passes that finished while the network ran.
  if (latest && latest.passes > (denoised.value?.passes ?? 0)) void run();
}

/** Follows the render's frames: studio's render session calls it with each one. */
export function onFrame(f: BoaRayFrame): void {
  latest = f;
  void run();
}

watch(denoiseQuality, (quality) => {
  denoised.value = null;
  // Choosing a quality is asking to see it.
  if (quality !== "off") showDenoised.value = true;
  void run();
});
