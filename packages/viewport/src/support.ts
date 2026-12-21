// Whether WebGPU can start here, asked without loading three.js: a page that can't run needs only this (`@3js-studio/viewport/support`).
/** Whether this browser can run the studio: WebGPU with an adapter. The reason when it can't. */
export async function webgpuSupport(): Promise<{ ok: true } | { ok: false; reason: string }> {
  const gpu = (globalThis.navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return { ok: false, reason: "This browser has no WebGPU." };
  try {
    const adapter = await gpu.requestAdapter();
    return adapter ? { ok: true } : { ok: false, reason: "WebGPU is here, but the browser gave no GPU adapter (it may be turned off, or the GPU blocklisted)." };
  } catch (error) {
    return { ok: false, reason: `WebGPU failed to start: ${error instanceof Error ? error.message : String(error)}` };
  }
}
