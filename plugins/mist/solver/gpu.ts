// Mist's WebGPU device: its own, as Water's cook has, asking the adapter for the large buffers the droplets and a frame's leaves need
// (a batch of 10 million droplets is 160 MB; a frame of the Footsteps demo is about 470 MB of leaves before it is written as half floats).
let shared: Promise<GPUDevice> | null = null;

export const NEEDS_WEBGPU = "Mist simulates on the GPU through WebGPU, which this browser didn't give: Chrome or Edge do, Firefox from version 141 on Windows.";

export function mistDevice(): Promise<GPUDevice> {
  shared ??= (async () => {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error(NEEDS_WEBGPU);
    const l = adapter.limits;
    const device = await adapter.requestDevice({
      label: "mist",
      requiredLimits: {
        maxStorageBufferBindingSize: l.maxStorageBufferBindingSize,
        maxBufferSize: l.maxBufferSize,
        maxStorageBuffersPerShaderStage: Math.min(l.maxStorageBuffersPerShaderStage, 10),
        maxComputeWorkgroupStorageSize: l.maxComputeWorkgroupStorageSize,
      },
    });
    device.lost.then(() => (shared = null));
    return device;
  })();
  shared.catch(() => (shared = null));
  return shared;
}
