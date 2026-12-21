// Open Image Denoise's two lightmap networks on WebGPU (oidn-webgpu): one for light, one for its direction. Both see one
// image and no guides. Around them, what OIDN's RTLightmap filter does (core/rtlightmap_filter): light over the whole
// image's exposure and through its logarithmic transfer, directions moved from -1..1 to 0..1.
import { autoexposure } from "./denoise";

export type LightmapDenoiser = {
  /** Denoises an RGB image (3 floats a pixel): light, or with `directional` directions whose parts are in -1..1. */
  run(width: number, height: number, image: Float32Array, directional: boolean): Promise<Float32Array>;
  dispose(): void;
};

/** `light` and `direction` are rtlightmap_hdr.tza and rtlightmap_dir.tza (`@boxofapps/ray-wasm/models/oidn-rtlightmap-*.tza`). */
export async function createLightmapDenoiser(light: Uint8Array, direction: Uint8Array): Promise<LightmapDenoiser> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) throw new Error("no WebGPU for the lightmap denoiser");
  const device = await adapter.requestDevice({
    requiredFeatures: adapter.features.has("shader-f16") ? ["shader-f16"] : [],
    requiredLimits: { maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize, maxBufferSize: adapter.limits.maxBufferSize },
  });
  const { loadDenoiser } = await import("oidn-webgpu");
  const networks = await Promise.all([
    loadDenoiser(light, { device, hdr: true, hdrTransfer: "log", precision: "auto" }),
    loadDenoiser(direction, { device, hdr: false, precision: "auto" }),
  ]).catch((e: unknown) => {
    device.destroy();
    throw e;
  });
  return {
    async run(width, height, image, directional) {
      const pixels = width * height;
      const rgba = new Float32Array(4 * pixels);
      for (let i = 0; i < pixels; i++) {
        for (let c = 0; c < 3; c++) {
          const v = image[3 * i + c]!;
          rgba[4 * i + c] = directional ? v * 0.5 + 0.5 : v;
        }
        rgba[4 * i + 3] = 1;
      }
      const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
      const input = device.createBuffer({ size: rgba.byteLength, usage });
      const readback = device.createBuffer({ size: rgba.byteLength, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      try {
        device.queue.writeBuffer(input, 0, rgba);
        const color = { data: input, width, height };
        const { output } = await networks[directional ? 1 : 0].denoise({ color }, directional ? {} : { inputScale: autoexposure(width, height, image) });
        const encoder = device.createCommandEncoder();
        encoder.copyBufferToBuffer(output.data, 0, readback, 0, rgba.byteLength);
        device.queue.submit([encoder.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        const clean = new Float32Array(readback.getMappedRange());
        const out = new Float32Array(3 * pixels);
        for (let i = 0; i < pixels; i++)
          for (let c = 0; c < 3; c++) {
            const v = clean[4 * i + c]!;
            out[3 * i + c] = directional ? v * 2 - 1 : v;
          }
        readback.unmap();
        return out;
      } finally {
        input.destroy();
        readback.destroy();
      }
    },
    dispose() {
      for (const n of networks) n.dispose();
      device.destroy();
    },
  };
}
