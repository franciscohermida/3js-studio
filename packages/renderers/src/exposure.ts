// The scale Open Image Denoise puts on an HDR image before its network sees it: 0.18 over the geometric mean luminance of
// the image's bins of about 16 × 16 pixels (OIDN's autoexposure). oidn-webgpu works it out for CPU input and uses 1 for GPU
// input, so the GPU tracers give it theirs: without it a dim scene, shown at a raised exposure, came out of the denoiser
// with up to twice the error (docs/renderers/README.md). The bins' means are taken on the GPU, where the image is; their logs
// and the mean of those here, from a few kilobytes read back.

const code = (texture: boolean) => /* wgsl */ `
struct Size { width: u32, height: u32, bins_x: u32, bins_y: u32 }
@group(0) @binding(0) var<uniform> size: Size;
@group(0) @binding(1) ${texture ? "var image: texture_2d<f32>" : "var<storage, read> image: array<vec4f>"};
@group(0) @binding(2) var<storage, read_write> bins: array<f32>;
// Negative and NaN light count as none, and infinity as the largest finite value.
fn clean(v: f32) -> f32 { return select(0.0, min(v, 3.0e38), v > 0.0); }
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= size.bins_x || id.y >= size.bins_y) { return; }
  let low = vec2u(id.x * size.width / size.bins_x, id.y * size.height / size.bins_y);
  let high = vec2u((id.x + 1u) * size.width / size.bins_x, (id.y + 1u) * size.height / size.bins_y);
  let share = 1.0 / f32((high.x - low.x) * (high.y - low.y));
  var sum = 0.0;
  for (var y = low.y; y < high.y; y++) {
    for (var x = low.x; x < high.x; x++) {
      let c = ${texture ? "textureLoad(image, vec2u(x, y), 0)" : "image[y * size.width + x]"};
      sum += share * (0.212671 * clean(c.r) + 0.71516 * clean(c.g) + 0.072169 * clean(c.b));
    }
  }
  bins[id.y * size.bins_x + id.x] = sum;
}`;

const pipelines = new WeakMap<GPUDevice, Map<boolean, Promise<GPUComputePipeline>>>();
// Made async: a shader that doesn't compile is then an error, where a plain pipeline would leave every mean 0 and the scale 1.
function pipelineOf(device: GPUDevice, texture: boolean): Promise<GPUComputePipeline> {
  let made = pipelines.get(device);
  if (!made) pipelines.set(device, (made = new Map()));
  let pipeline = made.get(texture);
  if (!pipeline) {
    const module = device.createShaderModule({ code: code(texture) });
    const entries: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
      // Unfilterable: a 32-bit float texture may not be filterable on the device, and this one is only loaded.
      { binding: 1, visibility: GPUShaderStage.COMPUTE, ...(texture ? { texture: { sampleType: "unfilterable-float" as const } } : { buffer: { type: "read-only-storage" as const } }) },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
    ];
    pipeline = device.createComputePipelineAsync({ layout: device.createPipelineLayout({ bindGroupLayouts: [device.createBindGroupLayout({ entries })] }), compute: { module, entryPoint: "main" } });
    made.set(texture, pipeline);
  }
  return pipeline;
}

/** OIDN's scale for an image on the GPU: RGBA 32-bit floats in a buffer, the top row first, or a float texture. 1 for a black one. */
export async function autoexposure(device: GPUDevice, image: GPUBuffer | GPUTexture, width: number, height: number): Promise<number> {
  const texture = "createView" in image;
  const bins = [Math.ceil(width / 16), Math.ceil(height / 16)] as const;
  const count = bins[0] * bins[1];
  const size = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const means = device.createBuffer({ size: count * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const read = device.createBuffer({ size: count * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  try {
    device.queue.writeBuffer(size, 0, new Uint32Array([width, height, bins[0], bins[1]]));
    const pipeline = await pipelineOf(device, texture);
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: size } }, { binding: 1, resource: texture ? image.createView() : { buffer: image } }, { binding: 2, resource: { buffer: means } }] });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(bins[0] / 8), Math.ceil(bins[1] / 8));
    pass.end();
    encoder.copyBufferToBuffer(means, 0, read, 0, count * 4);
    device.queue.submit([encoder.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    let sum = 0;
    let lit = 0;
    for (const mean of new Float32Array(read.getMappedRange()))
      if (mean > 1e-8) {
        sum += Math.log2(mean);
        lit++;
      }
    return lit ? 0.18 / 2 ** (sum / lit) : 1;
  } finally {
    size.destroy();
    means.destroy();
    read.destroy();
  }
}
