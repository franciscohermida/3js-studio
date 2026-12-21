// boa-ray's GPU renderer in a dedicated worker (WebGPU works in one), driven by GpuRemote (./gpu.ts): reading a scene,
// decoding its maps and building its trees take a minute on a large one, and on the page's own thread they froze it.
// Commands run one after another in the order they came, each once the one before is done (a read holds the renderer
// until its frame is back).
import init, { GpuRenderer, GpuScene, kernel_wgsl, last_panic, memory_bytes } from "./wasm/boa_ray_wasm.js";

export type GpuState = { width: number; height: number; warnings: string; passes: number };

export type ToGpu =
  | { type: "create"; id: number; vrscene: string; names: string[]; sizes: Uint32Array; blob: Uint8Array; maxDepth: number }
  | { type: "render"; id: number; passes: number }
  | { type: "read"; id: number }
  | { type: "guides"; id: number }
  | { type: "update"; id: number; text: string; removed: string[] | undefined; names: string[]; sizes: Uint32Array; blob: Uint8Array }
  | { type: "camera"; id: number; transform: Float32Array; fov: number; shiftX: number; shiftY: number }
  | { type: "resolution"; id: number; width: number; height: number };

export type FromGpu =
  | { type: "ok"; id: number; value: unknown; state: GpuState }
  | { type: "error"; id: number; message: string }
  /** The module ended (a panic, or memory that ran out): nothing more answers */
  | { type: "trapped"; message: string };

let renderer: GpuRenderer | null = null;
let queue: Promise<unknown> = Promise.resolve();
const post = (m: FromGpu, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

const state = (): GpuState => {
  const r = renderer!;
  return { width: r.width(), height: r.height(), warnings: r.warnings(), passes: r.passes() };
};

// A trap inside an async call is thrown where nobody awaits it: it ends up here
const trapped = (error: unknown) => {
  if (!(error instanceof WebAssembly.RuntimeError)) return;
  let panic = "";
  let memory = 0;
  try {
    panic = last_panic();
    memory = memory_bytes();
  } catch {
    // The module may not answer after its trap
  }
  const megabytes = `${Math.round(memory / 2 ** 20)} MB of memory`;
  const cause = panic ? `failed: ${panic}, with ${megabytes}` : `ran out of memory or failed, with ${megabytes}`;
  post({ type: "trapped", message: `boa-ray ${cause} (${error.message})` });
};
self.addEventListener("error", (e) => trapped((e as ErrorEvent).error));
self.addEventListener("unhandledrejection", (e) => trapped((e as PromiseRejectionEvent).reason));

/**
 * The pipelines the renderer is about to compile, compiled first with createComputePipelineAsync on a device of the same
 * adapter and limits. The renderer's own compile (wgpu's, synchronous) held the browser's GPU process for as long as it
 * took, and with it every WebGPU canvas on the page, tens of seconds on a scene with many features. Compiled
 * asynchronously the browser does it apart, and keeps it: the renderer's then takes milliseconds. A failure here costs
 * nothing but the wait: the renderer compiles them itself.
 */
// The pipelines compiled first so far, as JSON: an edit that needs no other compiles nothing
const compiled = new Set<string>();

async function compileFirst(all: { entry: string; constants: Record<string, number> }[]) {
  const pipelines = all.filter((p) => !compiled.has(JSON.stringify(p)));
  if (!pipelines.length) return;
  const gpu = (navigator as Navigator & { gpu?: GPU }).gpu;
  const adapter = await gpu?.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) return;
  const l = adapter.limits;
  const device = await adapter.requestDevice({
    requiredLimits: {
      maxStorageBufferBindingSize: l.maxStorageBufferBindingSize,
      maxBufferSize: l.maxBufferSize,
      maxStorageBuffersPerShaderStage: Math.max(l.maxStorageBuffersPerShaderStage, 8),
    },
  });
  try {
    const module = device.createShaderModule({ code: kernel_wgsl() });
    await Promise.all(
      pipelines.map((p) => device.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint: p.entry, constants: p.constants } })),
    );
    for (const p of pipelines) compiled.add(JSON.stringify(p));
  } finally {
    device.destroy();
  }
}

async function run(m: ToGpu): Promise<{ value: unknown; transfer?: Transferable[] }> {
  if (m.type === "create") {
    await init();
    const scene = new GpuScene(m.vrscene, m.names, m.sizes, m.blob, m.maxDepth);
    await compileFirst(JSON.parse(scene.pipelines())).catch(() => undefined);
    renderer = await GpuRenderer.open(scene);
    return { value: null };
  }
  const r = renderer;
  if (!r) throw new Error("boa-ray's GPU renderer isn't made");
  switch (m.type) {
    case "render":
      r.render(m.passes);
      return { value: null };
    case "read": {
      const rgba = (await r.read()) as Float32Array;
      return { value: rgba, transfer: [rgba.buffer] };
    }
    case "guides": {
      const both = (await r.read_guides()) as Float32Array;
      return { value: both, transfer: [both.buffer] };
    }
    case "update": {
      // The edited scene made ready, its pipelines compiled apart, then sent: the renderer keeps the scene and pipelines
      // it had until the new ones are ready
      const pipelines = JSON.parse(r.stage(m.text, m.removed, m.names, m.sizes, m.blob));
      await compileFirst(pipelines).catch(() => undefined);
      return { value: (await r.apply()) as boolean };
    }
    case "camera":
      r.set_camera(m.transform, m.fov, m.shiftX, m.shiftY);
      return { value: null };
    case "resolution":
      r.set_resolution(m.width, m.height);
      return { value: null };
  }
}

self.onmessage = (e: MessageEvent<ToGpu>) => {
  const m = e.data;
  queue = queue.then(async () => {
    try {
      const { value, transfer = [] } = await run(m);
      post({ type: "ok", id: m.id, value, state: state() }, transfer);
    } catch (error) {
      if (error instanceof WebAssembly.RuntimeError) return trapped(error);
      post({ type: "error", id: m.id, message: error instanceof Error ? error.message : String(error) });
    }
  });
};
