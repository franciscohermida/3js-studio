// Compiles pipelines for the page's GPU renderers (./gpu.ts), in a worker of the page's own that outlives them. A worker that
// ends destroys its devices, and Chrome then waits in its GPU process for what they are compiling: a renderer let go of in the
// minute its code maps' kernel took held up the next one, and every WebGPU canvas on the page, until that was done.
export type ToCompile = { id: number; source: string; pipelines: string };
export type Compiled = { id: number; error: string | null };

/**
 * The pipelines the renderer is about to compile, compiled first with createComputePipelineAsync on a device of the same
 * adapter and limits. The renderer's own compile (wgpu's, synchronous) held the browser's GPU process for as long as it
 * took, and with it every WebGPU canvas on the page, tens of seconds on a scene with many features. Compiled
 * asynchronously the browser does it apart, and keeps it: the renderer's then takes milliseconds. A failure here costs
 * nothing but the wait: the renderer compiles them itself.
 */
async function compile(source: string, wanted: string) {
  const pipelines = JSON.parse(wanted) as { entry: string; constants: Record<string, number> }[];
  const gpu = (navigator as Navigator & { gpu?: GPU }).gpu;
  const adapter = await gpu?.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) return;
  const l = adapter.limits;
  const device = await adapter.requestDevice({
    // The renderer's own (request_device in crates/boa-ray-gpu)
    requiredFeatures: (["shader-f16"] as const).filter((f) => adapter.features.has(f)),
    requiredLimits: {
      maxStorageBufferBindingSize: l.maxStorageBufferBindingSize,
      maxBufferSize: l.maxBufferSize,
      maxStorageBuffersPerShaderStage: Math.max(l.maxStorageBuffersPerShaderStage, 8),
    },
  });
  try {
    const module = device.createShaderModule({ code: source });
    await Promise.all(
      pipelines.map((p) => device.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint: p.entry, constants: p.constants } })),
    );
  } finally {
    device.destroy();
  }
}

self.onmessage = async (e: MessageEvent<ToCompile>) => {
  const { id, source, pipelines } = e.data;
  const error = await compile(source, pipelines).then(
    () => null,
    (e: unknown) => (e instanceof Error ? e.message : String(e)),
  );
  (self as unknown as Worker).postMessage({ id, error } satisfies Compiled);
};
