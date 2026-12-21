// A page's maps on the GPU: small files (AVIF, whatever the browser decodes) drawn into textures with their mips, and compressed there to BC7 by a
// compute pass, a quarter of the memory, where the GPU reads it (every desktop's does); plain RGBA elsewhere. A texture is made at its full size
// and can be filled twice: first from a small copy of its image, so a page can start, then from the whole one when it has come. What draws
// with it never changes.
//
// BC7 has eight ways to tell a block of 4 × 4; this uses one, mode 6: a line between two colours (7 bits a channel and one shared), 16 places
// along it. A map's block is nearly always along one line, and it is the way with the finest steps.
import { ExternalTexture } from "three";

const BC7 = /* wgsl */ `
struct Settings { size: vec2<u32>, blocks: vec2<u32>, stride: u32 }
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> made: array<vec4<u32>>;
@group(0) @binding(2) var<uniform> s: Settings;

const PLACES = array<f32, 16>(0., 4., 9., 13., 17., 21., 26., 30., 34., 38., 43., 47., 51., 55., 60., 64.);

struct Ends { a: vec3<u32>, b: vec3<u32>, pa: u32, pb: u32 }
struct Try { ends: Ends, at: array<u32, 16>, off: f32 }

/** One end in 7 bits a channel and a bit they share, whichever of the two is nearer. */
fn end7(c: vec3<f32>) -> vec4<u32> {
  let v = clamp(c, vec3(0.), vec3(255.));
  let q0 = clamp(floor(v / 2. + 0.5), vec3(0.), vec3(127.));
  let q1 = clamp(floor((v - 1.) / 2. + 0.5), vec3(0.), vec3(127.));
  let e0 = q0 * 2. - v;
  let e1 = q1 * 2. + 1. - v;
  if (dot(e0, e0) <= dot(e1, e1)) { return vec4(vec3<u32>(q0), 0u); }
  return vec4(vec3<u32>(q1), 1u);
}

fn attempt(px: ptr<function, array<vec3<f32>, 16>>, lo: vec3<f32>, hi: vec3<f32>) -> Try {
  var t: Try;
  let a = end7(lo);
  let b = end7(hi);
  t.ends = Ends(a.xyz, b.xyz, a.w, b.w);
  let c0 = vec3<f32>(a.xyz * 2u + a.w);
  let c1 = vec3<f32>(b.xyz * 2u + b.w);
  let d = c1 - c0;
  let dd = max(dot(d, d), 1e-6);
  t.off = 0.;
  for (var i = 0u; i < 16u; i++) {
    let k = u32(clamp(floor(dot((*px)[i] - c0, d) / dd * 15. + 0.5), 0., 15.));
    t.at[i] = k;
    let e = c0 + d * (PLACES[k] / 64.) - (*px)[i];
    t.off += dot(e, e);
  }
  return t;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  if (any(id.xy >= s.blocks)) { return; }
  var px: array<vec3<f32>, 16>;
  var mean = vec3(0.);
  var lo = vec3(255.);
  var hi = vec3(0.);
  for (var i = 0u; i < 16u; i++) {
    let c = textureLoad(image, min(id.xy * 4u + vec2(i & 3u, i >> 2u), s.size - 1u), 0).rgb * 255.;
    px[i] = c;
    mean += c;
    lo = min(lo, c);
    hi = max(hi, c);
  }
  mean /= 16.;
  // The line the block's colours lie along: its covariance's longest axis.
  var m = mat3x3<f32>();
  for (var i = 0u; i < 16u; i++) {
    let d = px[i] - mean;
    m[0] += d * d.x;
    m[1] += d * d.y;
    m[2] += d * d.z;
  }
  var axis = m[0];
  if (dot(m[1], m[1]) > dot(axis, axis)) { axis = m[1]; }
  if (dot(m[2], m[2]) > dot(axis, axis)) { axis = m[2]; }
  for (var k = 0u; k < 6u; k++) {
    let next = m * axis;
    let l = length(next);
    if (l < 1e-6) { break; }
    axis = next / l;
  }
  let l = length(axis);
  axis = select(vec3(0.57735), axis / max(l, 1e-6), l > 1e-6);
  var t0 = 1e9;
  var t1 = -1e9;
  for (var i = 0u; i < 16u; i++) {
    let t = dot(px[i] - mean, axis);
    t0 = min(t0, t);
    t1 = max(t1, t);
  }
  var best = attempt(&px, mean + axis * t0, mean + axis * t1);
  // The ends moved to where the places chosen would have them (least squares), while that helps.
  for (var pass_ = 0u; pass_ < 3u; pass_++) {
    var aa = 0.; var ab = 0.; var bb = 0.;
    var ax = vec3(0.); var bx = vec3(0.);
    for (var i = 0u; i < 16u; i++) {
      let w = PLACES[best.at[i]] / 64.;
      aa += (1. - w) * (1. - w); ab += w * (1. - w); bb += w * w;
      ax += (1. - w) * px[i]; bx += w * px[i];
    }
    let det = aa * bb - ab * ab;
    if (abs(det) < 1e-4) { break; }
    let next = attempt(&px, (ax * bb - bx * ab) / det, (bx * aa - ax * ab) / det);
    if (next.off >= best.off) { break; }
    best = next;
  }
  // The first pixel's place is told in three bits, so it is in the line's first half: turned round where it isn't.
  var e = best.ends;
  let turn = best.at[0] > 7u;
  if (turn) { e = Ends(e.b, e.a, e.pb, e.pa); }
  var w2 = e.pb;
  var w3 = 0u;
  for (var i = 0u; i < 16u; i++) {
    let k = select(best.at[i], 15u - best.at[i], turn);
    if (i == 0u) { w2 |= k << 1u; } else if (i < 8u) { w2 |= k << (4u * i); } else { w3 |= k << (4u * (i - 8u)); }
  }
  made[id.y * s.stride + id.x] = vec4(
    0x40u | (e.a.x << 7u) | (e.b.x << 14u) | (e.a.y << 21u) | (e.b.y << 28u),
    (e.b.y >> 4u) | (e.a.z << 3u) | (e.b.z << 10u) | (127u << 17u) | (127u << 24u) | (e.pa << 31u),
    w2, w3);
}
`;

/** A picture drawn over a whole target, sampled smoothly: from the image to the first mip, and from each mip to the next. */
const DRAW = /* wgsl */ `
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var smooth_: sampler;
struct V { @builtin(position) at: vec4<f32>, @location(0) uv: vec2<f32> }
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
  let p = vec2(f32((i << 1u) & 2u), f32(i & 2u));
  return V(vec4(p * 2. - 1., 0., 1.), vec2(p.x, 1. - p.y));
}
@fragment fn fs(v: V) -> @location(0) vec4<f32> { return textureSampleLevel(image, smooth_, v.uv, 0.); }
`;

export interface MapSize {
  width: number;
  height: number;
}

export class GpuMaps {
  /** Whether the maps are kept compressed (BC7). */
  readonly compressed: boolean;
  readonly #device: GPUDevice;
  readonly #draw = new Map<GPUTextureFormat, GPURenderPipeline>();
  readonly #module: GPUShaderModule;
  readonly #sampler: GPUSampler;
  #encode: GPUComputePipeline | null = null;
  readonly #made = new Map<string, { texture: ExternalTexture; gpu: GPUTexture; size: MapSize; color: boolean }>();

  constructor(device: GPUDevice) {
    this.#device = device;
    this.compressed = device.features.has("texture-compression-bc");
    this.#module = device.createShaderModule({ label: "map drawn", code: DRAW });
    this.#sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
  }

  /** The bytes the maps hold on the GPU. */
  get bytes(): number {
    let n = 0;
    for (const { size } of this.#made.values()) n += (size.width * size.height * (this.compressed ? 1 : 4) * 4) / 3;
    return Math.round(n);
  }

  /** A map's texture of that size, empty until it is filled: the same one whenever it is asked for. `color`: its image is sRGB, not data. */
  texture(id: string, size: MapSize, color: boolean): ExternalTexture {
    const key = `${id}:${color}`;
    const had = this.#made.get(key);
    if (had) return had.texture;
    if (this.compressed && (size.width % 4 || size.height % 4)) throw new Error(`A map of ${size.width} × ${size.height}: BC7 needs multiples of 4.`);
    const gpu = this.#device.createTexture({
      label: `map ${id.slice(0, 8)}`,
      size: [size.width, size.height],
      mipLevelCount: Math.floor(Math.log2(Math.max(size.width, size.height))) + 1,
      format: (this.compressed ? "bc7-rgba-unorm" : "rgba8unorm") + (color ? "-srgb" : "") as GPUTextureFormat,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | (this.compressed ? 0 : GPUTextureUsage.RENDER_ATTACHMENT),
    });
    const texture = new ExternalTexture(gpu as never);
    this.#made.set(key, { texture, gpu, size, color });
    return texture;
  }

  /** Fills the textures made of a map from its image, whatever its size; the image is the caller's to close. */
  fill(id: string, image: ImageBitmap): void {
    for (const color of [true, false]) {
      const m = this.#made.get(`${id}:${color}`);
      if (m) this.#fill(m, image);
    }
  }

  #fill(m: { gpu: GPUTexture; size: MapSize; color: boolean }, image: ImageBitmap): void {
    const device = this.#device;
    const seen = (m.color ? "rgba8unorm-srgb" : "rgba8unorm") as GPUTextureFormat;
    const use = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT;
    const from = device.createTexture({ label: "map image", size: [image.width, image.height], format: seen, usage: use | GPUTextureUsage.COPY_DST });
    // Turned over, as three hands an image to a texture (its rows from the bottom).
    device.queue.copyExternalImageToTexture({ source: image, flipY: true }, { texture: from }, [image.width, image.height]);
    const levels = m.gpu.mipLevelCount;
    // Drawn in the image's own colour space, so a mip averages light and not its encoding; read for BC7 as the bytes they are.
    const work = this.compressed ? device.createTexture({ label: "map mips", size: [m.size.width, m.size.height], mipLevelCount: levels, format: "rgba8unorm", viewFormats: ["rgba8unorm-srgb"], usage: use }) : m.gpu;
    const enc = device.createCommandEncoder({ label: "map" });
    const pipeline = this.#drawn(seen);
    for (let level = 0; level < levels; level++) {
      const source = level === 0 ? from.createView() : work.createView({ format: seen, baseMipLevel: level - 1, mipLevelCount: 1 });
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: work.createView({ format: seen, baseMipLevel: level, mipLevelCount: 1 }), loadOp: "clear", storeOp: "store" }] });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: source }, { binding: 1, resource: this.#sampler }] }));
      pass.draw(3);
      pass.end();
    }
    const buffers: GPUBuffer[] = [];
    if (this.compressed) {
      this.#encode ??= device.createComputePipeline({ label: "BC7", layout: "auto", compute: { module: device.createShaderModule({ label: "BC7", code: BC7 }), entryPoint: "main" } });
      for (let level = 0; level < levels; level++) {
        const size = [Math.max(1, m.size.width >> level), Math.max(1, m.size.height >> level)] as const;
        const blocks = size.map((n) => Math.ceil(n / 4)) as [number, number];
        // A copy's rows begin every 256 bytes: 16 blocks.
        const stride = Math.ceil(blocks[0] / 16) * 16;
        const made = device.createBuffer({ label: "BC7 blocks", size: stride * blocks[1] * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
        const settings = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(settings, 0, new Uint32Array([...size, ...blocks, stride, 0, 0, 0]));
        buffers.push(made, settings);
        const pass = enc.beginComputePass({ label: "BC7" });
        pass.setPipeline(this.#encode);
        pass.setBindGroup(0, device.createBindGroup({ layout: this.#encode.getBindGroupLayout(0), entries: [{ binding: 0, resource: work.createView({ format: "rgba8unorm", baseMipLevel: level, mipLevelCount: 1 }) }, { binding: 1, resource: { buffer: made } }, { binding: 2, resource: { buffer: settings } }] }));
        pass.dispatchWorkgroups(Math.ceil(blocks[0] / 8), Math.ceil(blocks[1] / 8));
        pass.end();
        enc.copyBufferToTexture({ buffer: made, bytesPerRow: stride * 16 }, { texture: m.gpu, mipLevel: level }, [blocks[0] * 4, blocks[1] * 4]);
      }
    }
    device.queue.submit([enc.finish()]);
    from.destroy();
    if (work !== m.gpu) work.destroy();
    for (const b of buffers) b.destroy();
  }

  #drawn(format: GPUTextureFormat): GPURenderPipeline {
    let p = this.#draw.get(format);
    if (!p) {
      p = this.#device.createRenderPipeline({ label: "map drawn", layout: "auto", vertex: { module: this.#module }, fragment: { module: this.#module, targets: [{ format }] }, primitive: { topology: "triangle-list" } });
      this.#draw.set(format, p);
    }
    return p;
  }

  dispose(): void {
    for (const { gpu } of this.#made.values()) gpu.destroy();
    this.#made.clear();
  }
}
