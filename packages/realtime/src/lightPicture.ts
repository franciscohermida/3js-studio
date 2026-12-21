// A lamp's light as it lands on a plane facing it, worked out once on the GPU into a picture three's lights carry: the lamp's own shape,
// lobe or cone, and whatever opening the scene puts in its way (an occluder of lamps.ts, an irregular outline with its holes too), as
// soft at its edges as the lamp's size makes them there. A shadow map sees an opening from the lamp's middle alone, its edges hard.
//
// Each texel is many rays to points spread over the lamp, each carrying what that point sends (filmLamps.ts fl_sent, the same as the
// water, the fog, the steam and the dust read), stopped or not by the openings. The door's own shadows on itself stay the shadow map's.
import * as THREE from "three";
import { StorageTexture, type WebGPURenderer } from "three/webgpu";

import { type Lamp, type LampAt, type Occluder, packLamps, peakOf, RECORD_TEXELS } from "./lamps.ts";
import { getWebGpuDevice } from "./waterSurface.ts";
import { FL_SOURCE } from "./shaders/filmLamps.ts";

const KERNEL = /* wgsl */ `
struct U { centre: vec4<f32>, right: vec4<f32>, up: vec4<f32>, from0: vec4<f32>, occ: vec2<i32>, rows: vec2<u32> };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var tab: texture_2d<f32>;
@group(0) @binding(2) var out: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var<storage, read_write> lit: array<f32>;

const RAYS = 256;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let size = textureDimensions(out);
  let id = vec2<u32>(gid.x, gid.y + u.rows.x);
  if (id.x >= size.x || id.y >= u.rows.y) { return; }
  // Its own turn of the pattern, so what noise is left is grain and not bands.
  var h = (id.x * 1664525u) ^ (id.y * 22695477u);
  h = (h ^ (h >> 15u)) * 2246822519u;
  h = (h ^ (h >> 13u)) * 3266489917u;
  let turn = f32((h ^ (h >> 16u)) & 0xffffffu) / 16777216.0;
  var sum = 0.0;
  for (var k = 0; k < RAYS; k++) {
    // Points spread evenly in four dimensions (Roberts' R4 sequence): two over the texel, two over the lamp.
    let q = fract(vec4<f32>(0.8566749, 0.7338919, 0.6287067, 0.5385973) * (f32(k) + 0.5) + turn * vec4<f32>(1.0, 7.0, 13.0, 29.0));
    let at = (vec2<f32>(id) + q.xy) / vec2<f32>(size) * 2.0 - 1.0;
    let P = u.centre.xyz + u.right.xyz * at.x + u.up.xyz * at.y;
    let b = fl_sent(tab, 0, P, q.zw * 2.0 - 1.0);
    if (b.w <= 0.0) { continue; }
    if (fl_blocked(tab, P, -b.xyz, u.occ.x, u.occ.y, 1u, false) > 0.0) { continue; }
    // Its falling off with distance is left to the light that carries the picture, where it has one.
    let v = P - u.from0.xyz;
    sum += b.w * mix(1.0, dot(v, v), u.from0.w);
  }
  let e = sum / f32(RAYS) * u.centre.w;
  lit[id.y * size.x + id.x] = e;
  textureStore(out, vec2<i32>(id), vec4<f32>(e, e, e, 1.0));
}
`;

export interface LightPictureOptions {
  lamp: Lamp;
  at: LampAt;
  /** The openings between the lamp and the plane, where they stand. */
  openings: { o: Occluder; at: THREE.Vector3[] }[];
  /** The plane's middle and its half-sizes across, in the lamps' space (metres, Max's axes): column 0 at −`right`, row 0 at −`up`. */
  centre: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  size?: number;
}

/**
 * The picture: 1 where the lamp's full light lands (a point's light over its fall with distance, a Direct light's as it is), and where on
 * the plane it holds any: the part over 1 % of its brightest, in shares of the half-sizes (x0, y0, x1, y1), or null for none.
 */
export interface LightPicture {
  texture: StorageTexture;
  lit: [number, number, number, number] | null;
}

export async function lightPicture(renderer: WebGPURenderer, o: LightPictureOptions): Promise<LightPicture> {
  const device = getWebGpuDevice(renderer);
  const N = o.size ?? 512;
  const only = new Set([o.lamp.pass]);
  // One table of its own: the lamp, then the openings, all shadowing it (pass "a", the first bit).
  const table = packLamps([{ lamp: { ...o.lamp, pass: "a", haze: undefined }, at: o.at }], o.openings.map(({ o: x, at }) => ({ o: { ...x, shadows: x.shadows.has([...only][0]!) ? new Set(["a"]) : new Set<string>() }, at })));
  const tab = device.createTexture({ label: "light picture lamps", size: [RECORD_TEXELS, table.rows], format: "rgba32float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: tab }, table.data.buffer as ArrayBuffer, { offset: table.data.byteOffset, bytesPerRow: RECORD_TEXELS * 16, rowsPerImage: table.rows }, [RECORD_TEXELS, table.rows]);

  const texture = new StorageTexture(N, N);
  texture.type = THREE.HalfFloatType;
  texture.format = THREE.RGBAFormat;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  const inside = renderer as unknown as { initTexture(t: THREE.Texture): void; backend: { get(o: object): { texture: GPUTexture } } };
  inside.initTexture(texture);

  const beam = o.lamp.kind === "round" || o.lamp.kind === "shaft";
  // Over the lamp's peak, before its colour: a rectangle's row carries its radiance, so the light it sends is over its area and lobe.
  const peak = peakOf(o.lamp) / Math.max(o.lamp.intensity, 1e-12);
  const module = device.createShaderModule({ label: "light picture", code: [FL_SOURCE.fl_row, FL_SOURCE.fl_blocked, FL_SOURCE.fl_beam, FL_SOURCE.fl_sent, KERNEL].join("\n") });
  const pipeline = await device.createComputePipelineAsync({ label: "light picture", layout: "auto", compute: { module, entryPoint: "main" } });
  const lit = device.createBuffer({ label: "light picture lit", size: N * N * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const read = device.createBuffer({ label: "light picture read", size: N * N * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  // In strips, a submit each, so no single one holds the GPU long (an outline of many edges, 256 rays a texel).
  const strip = 64;
  const uniforms: GPUBuffer[] = [];
  for (let y = 0; y < N; y += strip) {
    const data = new ArrayBuffer(80);
    new Float32Array(data).set([...o.centre.toArray(), 1 / Math.max(peak, 1e-12), ...o.right.toArray(), 0, ...o.up.toArray(), 0, ...o.at.centre.toArray(), beam ? 0 : 1]);
    new Int32Array(data).set(table.occluders, 16);
    new Uint32Array(data).set([y, Math.min(N, y + strip)], 18);
    const u = device.createBuffer({ label: "light picture u", size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(u, 0, data);
    uniforms.push(u);
    const enc = device.createCommandEncoder({ label: "light picture" });
    const pass = enc.beginComputePass({ label: "light picture" });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: u } }, { binding: 1, resource: tab.createView() }, { binding: 2, resource: inside.backend.get(texture).texture.createView() }, { binding: 3, resource: { buffer: lit } }] }));
    pass.dispatchWorkgroups(N / 8, strip / 8);
    pass.end();
    if (y + strip >= N) enc.copyBufferToBuffer(lit, 0, read, 0, N * N * 4);
    device.queue.submit([enc.finish()]);
  }
  await read.mapAsync(GPUMapMode.READ);
  const E = new Float32Array(read.getMappedRange());
  const top = E.reduce((a, b) => Math.max(a, b), 0);
  let [x0, y0, x1, y1] = [N, N, -1, -1];
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++)
      if (E[y * N + x]! > 0.01 * top) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
  read.unmap();
  for (const b of [...uniforms, lit, read]) b.destroy();
  tab.destroy();
  const share = (i: number) => (i / N) * 2 - 1;
  return { texture, lit: top > 0 ? [share(x0), share(y0), share(x1 + 1), share(y1 + 1)] : null };
}
