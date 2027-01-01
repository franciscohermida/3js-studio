/// <reference types="@webgpu/types" />
// A picture of the frame made where it is, on the renderer's own GPU device: averaged, exposed and filtered, denoised by
// OIDN's network, and drawn as an image for the page. Read back instead, denoised by a device of its own and drawn by the
// page, most of a moving view's time went into carrying it. In the GPU worker only (./gpu-worker.ts).
//
// The picture is what read_planes gives (crates/boa-ray-gpu), and the denoiser is fed as ./denoise.ts feeds it: OIDN's
// autoexposure over the whole frame, clean guides, zeros to a multiple of 16.
import type { Denoiser } from "oidn-webgpu";

/** How a picture is drawn: its light times 2^`exposure`, then `tone` ("neutral": Khronos PBR Neutral, as three.js has it;
 *  "none": cut at 1), then sRGB. `raw` draws it as traced though there is a denoiser. */
export type Look = { exposure: number; tone: "neutral" | "none"; raw?: boolean };

/** Where the frame is, as GpuRenderer.on_card gives it. */
export type OnCard = [device: GPUDevice, sums: GPUBuffer, joined: GPUBuffer | undefined, numbers: Float32Array];

const WGSL = /* wgsl */ `
struct Picture {
  size: vec2u,
  /** The network's, a multiple of 16 */
  padded: vec2u,
  exposure: vec3f,
  /** The passes the connections' sums hold, 0 for none */
  joined: f32,
  /** Of the pixel filter, along one axis */
  taps: u32,
  stops: f32,
  neutral: u32,
}
@group(0) @binding(0) var<uniform> picture: Picture;
@group(0) @binding(1) var<storage, read> a: array<vec4f>;
@group(0) @binding(2) var<storage, read> b: array<vec4f>;
@group(0) @binding(3) var<storage, read> scale: f32;
@group(0) @binding(4) var<storage, read_write> out: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> albedo: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> normal: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> number: f32;
@group(0) @binding(8) var<storage, read> weights: array<f32>;

fn finite(v: vec3f) -> vec3f {
  return select(v, vec3f(0.0), (bitcast<vec3u>(v) & vec3u(0x7f800000u)) == vec3u(0x7f800000u));
}

// The mean of the samples each pixel kept
@compute @workgroup_size(8, 8) fn mean(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= picture.size)) { return; }
  let p = id.y * picture.size.x + id.x;
  let pixels = picture.size.x * picture.size.y;
  let sum = a[p] / max(a[pixels + p].w, 1.0);
  var joined = vec3f(0.0);
  if (picture.joined > 0.0) { joined = b[p].rgb / picture.joined; }
  out[p] = vec4f((sum.rgb + joined) * picture.exposure, sum.a);
}

// The pixel filter along rows, then columns, holding the edge pixels
fn filtered(at: vec2i, along: vec2i) -> vec4f {
  let last = vec2i(picture.size) - 1;
  let reach = i32(picture.taps / 2u);
  var sum = vec4f(0.0);
  for (var k = 0; k < i32(picture.taps); k++) {
    let q = clamp(at + along * (k - reach), vec2i(0), last);
    sum += a[u32(q.y) * picture.size.x + u32(q.x)] * weights[k];
  }
  return sum;
}
@compute @workgroup_size(8, 8) fn across(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= picture.size)) { return; }
  out[id.y * picture.size.x + id.x] = filtered(vec2i(id.xy), vec2i(1, 0));
}
@compute @workgroup_size(8, 8) fn down(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= picture.size)) { return; }
  out[id.y * picture.size.x + id.x] = filtered(vec2i(id.xy), vec2i(0, 1));
}

// OIDN's autoexposure: 0.18 over the geometric mean of the luminance of the picture's bins, about 16 x 16 pixels each
fn bins() -> vec2u { return (picture.size + 15u) / 16u; }
@compute @workgroup_size(1) fn bin(@builtin(global_invocation_id) id: vec3u) {
  let first = id.xy * picture.size / bins();
  let to = (id.xy + 1u) * picture.size / bins();
  var sum = 0.0;
  for (var y = first.y; y < to.y; y++) {
    for (var x = first.x; x < to.x; x++) {
      sum += dot(max(finite(a[y * picture.size.x + x].rgb), vec3f(0.0)), vec3f(0.212671, 0.71516, 0.072169));
    }
  }
  let n = to - first;
  out[id.y * bins().x + id.x] = vec4f(sum / f32(n.x * n.y));
}
@compute @workgroup_size(1) fn expose() {
  var sum = 0.0;
  var count = 0.0;
  for (var k = 0u; k < bins().x * bins().y; k++) {
    let light = a[k].x;
    if (light > 1e-8) {
      sum += log2(light);
      count += 1.0;
    }
  }
  number = select(1.0, 0.18 / exp2(sum / max(count, 1.0)), count > 0.0);
}

// What the network takes
@compute @workgroup_size(8, 8) fn pad(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= picture.padded)) { return; }
  let to = id.y * picture.padded.x + id.x;
  if (any(id.xy >= picture.size)) {
    out[to] = vec4f(0.0);
    albedo[to] = vec4f(0.0);
    normal[to] = vec4f(0.0);
    return;
  }
  let p = id.y * picture.size.x + id.x;
  let pixels = picture.size.x * picture.size.y;
  let kept = max(b[pixels + p].w, 1.0);
  out[to] = vec4f(max(finite(a[p].rgb), vec3f(0.0)) * scale, 1.0);
  albedo[to] = vec4f(clamp(finite(b[pixels + p].rgb / kept), vec3f(0.0), vec3f(1.0)), 1.0);
  normal[to] = vec4f(clamp(finite(b[2u * pixels + p].rgb / kept), vec3f(-1.0), vec3f(1.0)) * 0.5 + 0.5, 1.0);
}
// What it gives, as the picture was, with that one's alpha
@compute @workgroup_size(8, 8) fn unpad(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= picture.size)) { return; }
  let p = id.y * picture.size.x + id.x;
  out[p] = vec4f(max(finite(a[id.y * picture.padded.x + id.x].rgb), vec3f(0.0)) / scale, b[p].a);
}

@vertex fn corner(@builtin(vertex_index) k: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32(k & 1u), f32(k >> 1u)) * 4.0 - 1.0, 0.0, 1.0);
}
// Khronos PBR Neutral (pbrNeutral.glsl, Apache-2.0: THIRD_PARTY_NOTICES.md)
fn neutral(light: vec3f) -> vec3f {
  let start = 0.8 - 0.04;
  let low = min(light.r, min(light.g, light.b));
  let c = light - select(0.04, low - 6.25 * low * low, low < 0.08);
  let peak = max(c.r, max(c.g, c.b));
  if (peak < start) { return c; }
  let d = 1.0 - start;
  let less = 1.0 - d * d / (peak + d - start);
  return mix(c * less / peak, vec3f(less), 1.0 - 1.0 / (0.15 * (peak - less) + 1.0));
}
@fragment fn draw(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let q = vec2u(at.xy);
  var c = finite(a[q.y * picture.size.x + q.x].rgb) * exp2(picture.stops);
  if (picture.neutral != 0u) { c = neutral(c); }
  c = clamp(c, vec3f(0.0), vec3f(1.0));
  return vec4f(select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3f(0.0031308)), 1.0);
}
`;

const ENTRIES = ["mean", "across", "down", "bin", "expose", "pad", "unpad"] as const;
type Entry = (typeof ENTRIES)[number];

type Networks = { whole: Denoiser; moving: Denoiser };

/** The picture last made: its size, and whether there is a denoised one. */
export type Made = { width: number; height: number; denoised: boolean };

export class Card {
  readonly device: GPUDevice;
  private readonly steps: Record<Entry, GPUComputePipeline>;
  private readonly drawing: GPURenderPipeline;
  private readonly uniform: GPUBuffer;
  private readonly scale: GPUBuffer;
  private readonly canvas = new OffscreenCanvas(1, 1);
  private readonly context: GPUCanvasContext;
  // A vec4 a pixel each, as large as the largest picture so far
  private held = new Map<string, GPUBuffer>();
  private weights: { of: string; buffer: GPUBuffer } | null = null;
  private networks: Networks | null = null;
  private exposure: number[] = [1, 1, 1];
  private joined = 0;
  private taps = 1;
  /** What was made last */
  made: Made | null = null;

  private constructor(device: GPUDevice, steps: Record<Entry, GPUComputePipeline>, drawing: GPURenderPipeline, format: GPUTextureFormat) {
    this.device = device;
    this.steps = steps;
    this.drawing = drawing;
    this.uniform = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.scale = device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE });
    this.context = this.canvas.getContext("webgpu")!;
    this.context.configure({ device, format, alphaMode: "opaque" });
  }

  static async open(device: GPUDevice): Promise<Card> {
    const module = device.createShaderModule({ code: WGSL });
    const format = navigator.gpu.getPreferredCanvasFormat();
    const [drawing, ...steps] = await Promise.all([
      device.createRenderPipelineAsync({
        layout: "auto",
        vertex: { module, entryPoint: "corner" },
        fragment: { module, entryPoint: "draw", targets: [{ format }] },
      }),
      ...ENTRIES.map((entryPoint) => device.createComputePipelineAsync({ layout: "auto", compute: { module, entryPoint } })),
    ]);
    return new Card(device, Object.fromEntries(ENTRIES.map((e, k) => [e, steps[k]!])) as Record<Entry, GPUComputePipeline>, drawing, format);
  }

  /** Networks from .tza weights, one for the whole picture and one for a moving view's small ones, for `take`. Pictures can
   *  be made meanwhile. */
  async load({ whole, moving }: { whole: Uint8Array; moving: Uint8Array | null }): Promise<Networks> {
    const { loadDenoiser } = await import("oidn-webgpu");
    const load = (tza: Uint8Array) => loadDenoiser(tza, { device: this.device, hdr: true, precision: "auto" });
    const first = await load(whole);
    return { whole: first, moving: moving ? await load(moving) : first };
  }

  /** Denoises with these from now on, or not; not while a picture is made. */
  take(networks: Networks | null) {
    const before = this.networks;
    this.networks = networks;
    for (const n of new Set([before?.whole, before?.moving])) n?.dispose();
  }

  /** Whether pictures are denoised. */
  get denoises(): boolean {
    return !!this.networks;
  }

  private buffer(name: string, pixels: number): GPUBuffer {
    const had = this.held.get(name);
    if (had && had.size >= 16 * pixels) return had;
    had?.destroy();
    const made = this.device.createBuffer({ label: name, size: 16 * pixels, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    this.held.set(name, made);
    return made;
  }

  private describe({ width, height }: { width: number; height: number }, look: Look | null) {
    const data = new ArrayBuffer(64);
    const [u, f] = [new Uint32Array(data), new Float32Array(data)];
    u.set([width, height, padded(width), padded(height)]);
    f.set([...this.exposure, this.joined], 4);
    u[8] = this.taps;
    f[9] = look?.exposure ?? 0;
    u[10] = look?.tone === "neutral" ? 1 : 0;
    this.device.queue.writeBuffer(this.uniform, 0, data);
  }

  private step(encoder: GPUCommandEncoder, entry: Entry, across: number, down: number, buffers: Record<number, GPUBuffer>) {
    const pipeline = this.steps[entry];
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    const entries = Object.entries({ 0: this.uniform, ...buffers }).map(([binding, buffer]) => ({ binding: Number(binding), resource: { buffer } }));
    pass.setBindGroup(0, this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries }));
    pass.dispatchWorkgroups(across, down);
    pass.end();
  }

  /**
   * Makes the picture of a frame, denoised where there is a network (`small` for the moving view's), and drawn where there is
   * a look. Resolves once the GPU is done with it, to the drawing; the picture stays here for `redraw` and `read`. `signal`
   * leaves it: an AbortError, and nothing to read.
   */
  async make([, sums, joined, numbers]: OnCard, size: { width: number; height: number }, small: boolean, look: Look | null, signal: AbortSignal): Promise<ImageBitmap | null> {
    const { device } = this;
    const { width, height } = size;
    const [w, h, pixels] = [padded(width), padded(height), width * height];
    this.made = null;
    [this.joined, this.exposure] = [numbers[0]!, [...numbers.subarray(1, 4)]];
    const weights = this.filter(numbers.slice(4));
    this.describe(size, look);
    const network = look?.raw ? null : this.networks && (small ? this.networks.moving : this.networks.whole);

    const groups = [Math.ceil(width / 8), Math.ceil(height / 8)] as const;
    const color = this.buffer("color", pixels);
    const encoder = device.createCommandEncoder();
    this.step(encoder, "mean", ...groups, { 1: sums, 2: joined ?? this.buffer("none", 1), 4: color });
    if (this.taps > 1) {
      const half = this.buffer("half filtered", pixels);
      this.step(encoder, "across", ...groups, { 1: color, 4: half, 8: weights });
      this.step(encoder, "down", ...groups, { 1: half, 4: color, 8: weights });
    }
    let drawing: ImageBitmap | null = null;
    if (!network) {
      device.queue.submit([encoder.finish()]);
      this.made = { width, height, denoised: false };
      if (look) drawing = this.draw(color, size);
      await device.queue.onSubmittedWorkDone();
      return drawing;
    }
    const bins = this.buffer("bins", Math.ceil(width / 16) * Math.ceil(height / 16));
    this.step(encoder, "bin", Math.ceil(width / 16), Math.ceil(height / 16), { 1: color, 4: bins });
    this.step(encoder, "expose", 1, 1, { 1: bins, 7: this.scale });
    const [light, albedo, normal] = [this.buffer("network's light", w * h), this.buffer("network's albedo", w * h), this.buffer("network's normal", w * h)];
    this.step(encoder, "pad", w / 8, h / 8, { 1: color, 2: sums, 3: this.scale, 4: light, 5: albedo, 6: normal });
    device.queue.submit([encoder.finish()]);
    const image = (data: GPUBuffer) => ({ data, width: w, height: h });
    await network.denoise(
      { color: image(light), albedo: image(albedo), normal: image(normal) },
      {
        // In one go. In parts it could be left between two, but those are shaders of their own, which take Chrome half a
        // minute to compile the first time
        priority: "throughput",
        signal,
        progress: ({ output, index, count }) => {
          if (index !== count - 1) return;
          const rest = device.createCommandEncoder();
          this.step(rest, "unpad", ...groups, { 1: output.data, 2: color, 3: this.scale, 4: this.buffer("denoised", pixels) });
          device.queue.submit([rest.finish()]);
          this.made = { width, height, denoised: true };
          if (look) drawing = this.draw(this.buffer("denoised", pixels), size);
        },
      },
    );
    await device.queue.onSubmittedWorkDone();
    return drawing;
  }

  /** The picture made last, drawn with another look. */
  redraw(look: Look): ImageBitmap | null {
    if (!this.made) return null;
    this.describe(this.made, look);
    return this.draw(this.buffer(this.made.denoised && !look.raw ? "denoised" : "color", 1), this.made);
  }

  /** The picture made last, linear RGBA with straight alpha: as traced, and denoised (null where it isn't). */
  async read(): Promise<{ color: Float32Array; denoised: Float32Array | null } | null> {
    if (!this.made) return null;
    const { width, height, denoised } = this.made;
    const bytes = 16 * width * height;
    const copy = async (from: GPUBuffer) => {
      const to = this.device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const encoder = this.device.createCommandEncoder();
      encoder.copyBufferToBuffer(from, 0, to, 0, bytes);
      this.device.queue.submit([encoder.finish()]);
      await to.mapAsync(GPUMapMode.READ);
      const data = new Float32Array(to.getMappedRange().slice(0));
      to.destroy();
      return data;
    };
    const [color, clean] = await Promise.all([copy(this.buffer("color", 1)), denoised ? copy(this.buffer("denoised", 1)) : null]);
    return { color, denoised: clean };
  }

  private filter(weights: Float32Array): GPUBuffer {
    const of = weights.join();
    if (this.weights?.of !== of) {
      this.weights?.buffer.destroy();
      const buffer = this.device.createBuffer({ size: weights.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(buffer, 0, weights as Float32Array<ArrayBuffer>);
      this.weights = { of, buffer };
    }
    this.taps = weights.length;
    return this.weights.buffer;
  }

  private draw(from: GPUBuffer, { width, height }: { width: number; height: number }): ImageBitmap {
    const { canvas, device } = this;
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store" }] });
    pass.setPipeline(this.drawing);
    const entries = [this.uniform, from].map((buffer, binding) => ({ binding, resource: { buffer } }));
    pass.setBindGroup(0, device.createBindGroup({ layout: this.drawing.getBindGroupLayout(0), entries }));
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
    return canvas.transferToImageBitmap();
  }
}

const padded = (n: number) => Math.ceil(n / 16) * 16;
