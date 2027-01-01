// The air a lamp's light falls through, as one thing for whatever shows it: the haze (airShading.ts fogPointGlow, seen straight or mirrored
// in the water) and the motes of dust (dustSprites.ts) read the same light and the same air, so they show the same place.
//
// - The light: how much of the main lamp's rectangle each point of its way sees through the openings the scene puts before it, worked out
//   once on the GPU (`lightVolume`) as a small volume along the light. Its edges are as soft as the lamp's size makes them there: sharp
//   just under the opening, wider with every metre. What moves is left out, and stops the light live.
// - The beam from above: its light through an uneven opening in the rock (rockOpening.ts), and the haze in it, worked out together each frame as
//   one volume along the beam (`LitAir`), so a ray through it takes one read a step.
// - The haze is mostly even, with a few faint wisps. Each is a smooth unevenness carried by the air: from every point the air's slow eddies are
//   followed back through time to where it came from, and read there, so what began as a soft shape is drawn out and folded as smoke is. Two
//   such histories overlap, each fading in, stretching and fading out while the other does the opposite, each time from new noise: wisps form
//   and go, nothing slides past as a picture would, and nothing repeats from place to place (the noise is hashed, with no tile) or in time.
import * as THREE from "three";
import { Storage3DTexture, type WebGPURenderer } from "three/webgpu";
import { sampler, texture3D, uniform } from "three/tsl";

import { isParallel, type Lamp, type LampAt, type Occluder, packLamps, RECORD_TEXELS } from "./lamps.ts";
import { FL_SOURCE } from "./shaders/lampShading.ts";
import { MASK, MASK_SLICES, openingLight } from "./rockOpening.ts";
import { getWebGpuDevice, gpuTextureOf } from "./gpu.ts";

export interface LightVolumeOptions {
  lamp: Lamp;
  at: LampAt;
  /** The openings between the lamp and the plane, where they stand. */
  openings: { o: Occluder; at: THREE.Vector3[] }[];
  /** Where the light lands: a plane facing it, its middle and its half-sizes across (metres, Max's axes). */
  centre: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  /** How far down its way (m from the lamp) the light is past the last opening. */
  from: number;
}

/** Texels across, and along the light. */
const ACROSS = 96;
const ALONG = 16;

const KERNEL = /* wgsl */ `
struct U { centre: vec4<f32>, right: vec4<f32>, up: vec4<f32>, lamp: vec4<f32>, aim: vec4<f32>, occ: vec4<i32> };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var tab: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> seen: array<f32>;
const RAYS = 128;
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let n = u32(u.occ.z);
  if (gid.x >= n || gid.y >= n) { return; }
  let slice = u32(u.occ.w);
  var h = (gid.x * 1664525u) ^ (gid.y * 22695477u) ^ (slice * 2654435761u);
  h = (h ^ (h >> 15u)) * 2246822519u;
  h = (h ^ (h >> 13u)) * 3266489917u;
  let turn = f32((h ^ (h >> 16u)) & 0xffffffu) / 16777216.0;
  var open = 0.0;
  var all = 0.0;
  for (var k = 0; k < RAYS; k++) {
    let q = fract(vec4<f32>(0.8566749, 0.7338919, 0.6287067, 0.5385973) * (f32(k) + 0.5) + turn * vec4<f32>(1.0, 7.0, 13.0, 29.0));
    let at = (vec2<f32>(gid.xy) + q.xy) / f32(n) * 2.0 - 1.0;
    let there = u.centre.xyz + u.right.xyz * at.x + u.up.xyz * at.y;
    // The point of this slice on the way to there: along the line from the lamp's middle, or straight back up parallel rays.
    let P = select(mix(u.lamp.xyz, there, u.aim.w), there + u.aim.xyz, u.lamp.w > 0.5);
    let b = fl_sent(tab, 0, P, q.zw * 2.0 - 1.0);
    all += b.w;
    if (b.w > 0.0) { open += b.w * (1.0 - fl_blocked(tab, P, -b.xyz, u.occ.x, u.occ.y, 1u, false)); }
  }
  seen[(slice * n + gid.y) * n + gid.x] = open / max(all, 1e-12);
}
`;

export interface LightVolume {
  /** The share of the lamp each point sees. */
  texture: THREE.Data3DTexture;
  /** From the lamps' space to it: x and y across (−1 to 1), z along, 0 just past the opening to 1 where the light lands (all over w). */
  matrix: THREE.Matrix4;
  /** How far from the lamp it begins (m); 0 for parallel rays, whose shape is the same all along. */
  near: number;
}

/** The main lamp's light along its way to where it lands, through what stands still before it. */
export async function lightVolume(renderer: WebGPURenderer, o: LightVolumeOptions): Promise<LightVolume> {
  const device = getWebGpuDevice(renderer);
  const table = packLamps([{ lamp: { ...o.lamp, pass: "a", haze: undefined }, at: o.at }], o.openings.map(({ o: x, at }) => ({ o: { ...x, shadows: new Set(x.shadows.has(o.lamp.pass) ? ["a"] : []) }, at })));
  const tab = device.createTexture({ label: "light volume lamps", size: [RECORD_TEXELS, table.rows], format: "rgba32float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture: tab }, table.data.buffer as ArrayBuffer, { offset: table.data.byteOffset, bytesPerRow: RECORD_TEXELS * 16, rowsPerImage: table.rows }, [RECORD_TEXELS, table.rows]);

  const parallel = isParallel(o.lamp);
  const eye = o.at.centre;
  const aim = parallel ? o.at.facing.clone().normalize() : o.centre.clone().sub(eye).normalize();
  const D = o.centre.clone().sub(eye).dot(aim);
  // Just past the opening, all of it: it may lie across the light at a slant.
  const near = Math.min(o.from + 0.25, D * 0.9);
  // Along the light the slices are even in 1/distance, as a soft edge's width is (in shares of the light's own width there).
  const depth = (k: number) => (parallel ? near + (D - near) * k : 1 / (1 / near + (1 / D - 1 / near) * k));

  const bytes = ACROSS * ACROSS * ALONG * 4;
  const seen = device.createBuffer({ label: "light volume", size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const read = device.createBuffer({ label: "light volume read", size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const module = device.createShaderModule({ label: "light volume", code: [FL_SOURCE.fl_row, FL_SOURCE.fl_blocked, FL_SOURCE.fl_beam, FL_SOURCE.fl_sent, KERNEL].join("\n") });
  const pipeline = await device.createComputePipelineAsync({ label: "light volume", layout: "auto", compute: { module, entryPoint: "main" } });
  const uniforms: GPUBuffer[] = [];
  for (let k = 0; k < ALONG; k++) {
    const d = depth(k / (ALONG - 1));
    const data = new ArrayBuffer(96);
    const back = parallel ? aim.clone().multiplyScalar(d - D) : aim;
    new Float32Array(data).set([...o.centre.toArray(), 0, ...o.right.toArray(), 0, ...o.up.toArray(), 0, ...eye.toArray(), parallel ? 1 : 0, ...back.toArray(), d / D]);
    new Int32Array(data).set([...table.occluders, ACROSS, k], 20);
    const u = device.createBuffer({ label: "light volume u", size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(u, 0, data);
    uniforms.push(u);
    const enc = device.createCommandEncoder({ label: "light volume" });
    const pass = enc.beginComputePass({ label: "light volume" });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: u } }, { binding: 1, resource: tab.createView() }, { binding: 2, resource: { buffer: seen } }] }));
    pass.dispatchWorkgroups(ACROSS / 8, ACROSS / 8);
    pass.end();
    if (k === ALONG - 1) enc.copyBufferToBuffer(seen, 0, read, 0, bytes);
    device.queue.submit([enc.finish()]);
  }
  await read.mapAsync(GPUMapMode.READ);
  const E = new Float32Array(read.getMappedRange());
  const share = Uint8Array.from(E, (e) => Math.round(255 * Math.min(1, e)));
  // Nothing past its sides: what is read outside takes the rim's texel.
  for (let k = 0; k < ALONG; k++)
    for (let i = 0; i < ACROSS; i++)
      for (const [x, y] of [[i, 0], [i, ACROSS - 1], [0, i], [ACROSS - 1, i]]) share[(k * ACROSS + y!) * ACROSS + x!] = 0;
  read.unmap();
  for (const b of [...uniforms, seen, read]) b.destroy();
  tab.destroy();

  const hu = o.right.length();
  const hv = o.up.length();
  const x = o.right.clone().multiplyScalar(1 / (hu * hu));
  const y = o.up.clone().multiplyScalar(1 / (hv * hv));
  const row = (v: THREE.Vector3, at: THREE.Vector3, add = 0): [number, number, number, number] => [v.x, v.y, v.z, add - v.dot(at)];
  const matrix = new THREE.Matrix4();
  if (parallel) matrix.set(...row(x, o.centre), ...row(y, o.centre), ...row(aim.clone().multiplyScalar(1 / (D - near)), eye, -near / (D - near)), 0, 0, 0, 1);
  else {
    // z over w: (1/near − 1/d) over (1/near − 1/D), with w the distance d.
    const s = 1 / (1 / near - 1 / D);
    matrix.set(...row(x.multiplyScalar(D), eye), ...row(y.multiplyScalar(D), eye), ...row(aim.clone().multiplyScalar(s / near), eye, -s), ...row(aim, eye));
  }
  return { texture: texture3(share, [ACROSS, ACROSS, ALONG], THREE.ClampToEdgeWrapping), matrix, near: parallel ? 0 : near };
}

function texture3(data: Uint8Array, [w, h, d]: [number, number, number], wrap: THREE.Wrapping): THREE.Data3DTexture {
  const t = new THREE.Data3DTexture(data as never, w, h, d);
  t.format = THREE.RedFormat;
  t.type = THREE.UnsignedByteType;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = wrap;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

/** The beam from above as the air volume holds it, in the lamps' space (metres, Max's axes, Z up). */
export interface SkyBeam {
  /** The middle of the opening, and the way its light falls (unit). */
  at: THREE.Vector3;
  way: THREE.Vector3;
  /** How far behind the opening its source is: the beam fans out from there. */
  source: number;
  /** The source's own width (a Gaussian's, metres): how fast the shape softens below the opening. */
  size: number;
  /** The opening: about how far out its rim is, and which one. */
  radius: number;
  opening: number;
  /** How far down (metres of height) the haze that shows it reaches. */
  depth: number;
  /** How far along the beam the volume goes on below the opening: past where its light lands. */
  long: number;
  /**
   * Where the light comes in: how much thicker the haze is just under the opening, over how many metres down that goes, and the halo of light
   * scattered many times round it: how strong (over the light once scattered there) and how wide its heart is (m).
   */
  glow: { near: number; over: number; halo: number; wide: number };
}

/** The volume is worked out a share at a time, one a frame (LitAir.update). */
const SLABS = 4;
/** The volume: texels across and along, how far past the opening's rim it goes (over `radius`), and how far above the opening (m). */
const AIR = { across: 176, along: 128, margin: 1.95, above: 2.2 };
/** The eddies that carry the haze: how many, their lengths (m), and how fast the air goes (m/s, its mean over all of them). */
const EDDIES = { count: 8, from: 1.5, to: 8, speed: 0.045 };
/** A wisp's life (s): fades in, is drawn out, fades. */
const LIFE = 44;

/** The eddies as WGSL constants: waves across which the air flows, so none of it piles up, larger ones faster (speed as the cube root of length). */
function eddies(): string {
  let seed = 41;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return ((seed >>> 8) & 0xffff) / 65535;
  };
  const unit = () => {
    const z = rand() * 2 - 1;
    const a = rand() * 2 * Math.PI;
    return new THREE.Vector3(Math.sqrt(1 - z * z) * Math.cos(a), Math.sqrt(1 - z * z) * Math.sin(a), z);
  };
  const waves = Array.from({ length: EDDIES.count }, (_, i) => {
    const long = EDDIES.from * (EDDIES.to / EDDIES.from) ** ((i + 0.6 * rand()) / (EDDIES.count - 0.4));
    const k = unit().multiplyScalar((2 * Math.PI) / long);
    return { k, a: k.clone().cross(unit()).normalize().multiplyScalar(Math.cbrt(long)), w: (rand() - 0.5) * 0.12, q: rand() * 6.2832 };
  });
  const all = Math.sqrt(waves.reduce((s, { a }) => s + a.lengthSq() / 2, 0));
  const f = (x: number) => x.toFixed(6);
  const list = (rows: string[]) => `array<vec4<f32>, ${EDDIES.count}>(${rows.join(", ")})`;
  return `const EDDY_K = ${list(waves.map(({ k, w }) => `vec4<f32>(${f(k.x)}, ${f(k.y)}, ${f(k.z)}, ${f(w)})`))};
const EDDY_A = ${list(waves.map(({ a, q }) => `vec4<f32>(${f((a.x / all) * EDDIES.speed)}, ${f((a.y / all) * EDDIES.speed)}, ${f((a.z / all) * EDDIES.speed)}, ${f(q)})`))};
`;
}

const BEAM_AIR = /* wgsl */ `
struct B { source: vec4<f32>, side: vec4<f32>, up: vec4<f32>, way: vec4<f32>, along: vec4<f32>, haze: vec4<f32> };
@group(0) @binding(0) var<uniform> b: B;
@group(0) @binding(1) var hole: texture_3d<f32>;
@group(0) @binding(2) var holeS: sampler;
@group(0) @binding(3) var made: texture_storage_3d<rgba16float, write>;
${eddies()}
fn hash3(c: vec3<i32>) -> vec3<f32> {
  var v = bitcast<vec3<u32>>(c) * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> vec3<u32>(16u);
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return vec3<f32>(v & vec3<u32>(0xffffu)) / 32767.5 - 1.0;
}
// Gradient noise from a hash of the lattice: no tile, so nothing repeats. About −1 to 1.
fn noise3(p: vec3<f32>) -> f32 {
  let i = vec3<i32>(floor(p));
  let f = fract(p);
  let w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  var c: array<f32, 8>;
  for (var k = 0; k < 8; k++) {
    let o = vec3<i32>(k & 1, (k >> 1) & 1, k >> 2);
    c[k] = dot(hash3(i + o), f - vec3<f32>(o));
  }
  let x = mix(vec4<f32>(c[0], c[2], c[4], c[6]), vec4<f32>(c[1], c[3], c[5], c[7]), w.x);
  let y = mix(x.xz, x.yw, w.y);
  return 1.2 * mix(y.x, y.y, w.z);
}
fn flow(p: vec3<f32>, t: f32) -> vec3<f32> {
  var v = vec3<f32>(0.0060, -0.0040, -0.0050);
  for (var e = 0; e < ${EDDIES.count}; e++) { v += EDDY_A[e].xyz * cos(dot(p, EDDY_K[e].xyz) + EDDY_K[e].w * t + EDDY_A[e].w); }
  return v;
}
// One history of the haze: where the air at p was when it began, and how uneven it was there: x broad, y thin sheets.
fn history(p: vec3<f32>, t: f32, age: f32, turn: f32) -> vec2<f32> {
  var q = p;
  let dt = age / 9.0;
  for (var s = 0; s < 9; s++) { q -= flow(q, t - (f32(s) + 0.5) * dt) * dt; }
  // Fresh noise each time: another place in it, far from the last.
  let from0 = q + vec3<f32>(37.0, -71.0, 113.0) * turn;
  let broad = noise3(from0 / 3.4);
  let mid = noise3(from0.yzx / 1.9 + 11.3);
  let fine = noise3(from0.zxy / 1.05 - 5.7);
  // A thin sheet where the noise passes through nothing, drawn out into a filament: smoke's shape. Only where the broad one lets it.
  let sheet = pow(max(0.0, 1.0 - abs(mid + 0.35 * fine) * 2.2), 2.0);
  return vec2<f32>(broad + 0.5 * mid, sheet * smoothstep(-0.05, 0.45, noise3(from0.zxy / 4.3 + 23.0)));
}
fn haze(p: vec3<f32>, t: f32) -> f32 {
  var sum = vec2<f32>(0.0);
  var sq = 0.0;
  for (var k = 0; k < 2; k++) {
    let at = t / ${LIFE.toFixed(1)} + 0.5 * f32(k) + 20.0;
    let turn = floor(at) * 2.0 + f32(k);
    let x = fract(at);
    let w = sin(3.14159265 * x) * sin(3.14159265 * x);
    // Never quite young: a wisp comes in already drawn out some.
    sum += w * history(p, t, (0.25 + 0.75 * x) * ${LIFE.toFixed(1)}, turn % 64.0);
    sq += w * w;
  }
  // Two histories half and half would be flatter than either: their spread is kept.
  let n = vec2<f32>(sum.x / sqrt(max(sq, 1e-4)), sum.y);
  return max(0.0, 1.0 + b.haze.y * n.x + b.haze.z * (n.y - 0.14));
}
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let size = textureDimensions(made);
  let id = gid + vec3<u32>(0u, 0u, u32(b.haze.w));
  if (any(id >= size)) { return; }
  let at = (vec3<f32>(id) + 0.5) / vec3<f32>(size);
  let a = mix(b.along.x, b.along.y, at.z);
  let q = at.xy * 2.0 - 1.0;
  let p = b.source.xyz + b.way.xyz * a + (b.side.xyz * q.x + b.up.xyz * q.y) * a;
  let thick = haze(p, b.haze.x);
  // The light: the opening seen from here, softer the farther below it. Above it, out of the dark: a short glow in the haze it comes in through.
  let below = a - b.source.w;
  let soft = clamp(max(below, 0.0) / a / b.along.z, 0.0, 1.0);
  let lit = textureSampleLevel(hole, holeS, vec3<f32>(at.xy, (soft * ${(MASK_SLICES - 1).toFixed(1)} + 0.5) / ${MASK_SLICES.toFixed(1)}), 0.0).r;
  let wide = textureSampleLevel(hole, holeS, vec3<f32>(at.xy, 1.0), 0.0).r;
  let u = below * -b.way.z / b.along.w;
  // Brightest where it comes in: the shafts come out of the glow over the metre above the hole, all there at it. Then it thins away down the layer, a beam with
  // no end to see.
  let down = smoothstep(-1.1, 0.1, below) * (1.0 - smoothstep(0.0, 1.0, u));
  let g = below / 1.5;
  // Thickest just under the hole, so the hole is the brightest of it.
  // Light scattered more than once there, so its shape is softer than the hole's own.
  let near = b.up.w * exp(-max(below, 0.0) / b.way.w) * textureSampleLevel(hole, holeS, vec3<f32>(at.xy, max(soft, 0.62)), 0.0).r;
  textureStore(made, id, vec4<f32>(((lit + near) * down + (0.55 + 0.3 * b.up.w) * wide * exp(-g * g)) * thick, thick, 0.0, 1.0));
}
`;

/** The light and the air as shaders read them (airShading.ts), shared by the haze, the water that mirrors it, and the dust. */
export class LitAir {
  readonly #volume;
  readonly #made: Storage3DTexture;
  readonly matrix = uniform(new THREE.Matrix4());
  /** From the lamps' space to the air's volume: x and y across (over w), z along (not over w). */
  readonly beam = uniform(new THREE.Matrix4());
  /** How uneven the haze is, 0 even (nothing of the beam's volume read), 1 as made; how far from the main lamp its volume begins (m). */
  readonly air = uniform(new THREE.Vector4(0, 0, 0, 0));
  /**
   * The specks of dust as the haze must know them: metres to which every mote is drawn, metres by which none is, how much of the main lamp's light they
   * scatter once they are too far to be drawn (over the haze lamp's color, for each metre of their air), and the height (m) their air thins out by.
   */
  readonly specks = uniform(new THREE.Vector4(1, 1, 0, 1));
  /** The halo round the opening (SkyBeam.glow): how strong, how wide its heart (m). */
  readonly glow = uniform(new THREE.Vector2(0, 1));
  /** How uneven: the broad drifts, the thin wisps. */
  readonly wisps = { broad: 0.6, thin: 2 };
  #pass: { device: GPUDevice; pipeline: GPUComputePipeline; group: GPUBindGroup; uniforms: GPUBuffer; data: Float32Array<ArrayBuffer>; hole: GPUTexture } | null = null;
  #slab = 0;
  #at = Number.NaN;

  /** The main lamp's light (lightVolume), or none: no lamp of the table is then marked to read it (lamps.ts `volume`). */
  constructor(light: LightVolume | null) {
    this.#volume = light?.texture ?? texture3(new Uint8Array(1), [1, 1, 1], THREE.ClampToEdgeWrapping);
    if (light) this.matrix.value.copy(light.matrix);
    this.air.value.z = light?.near ?? 1;
    this.#made = new Storage3DTexture(AIR.across, AIR.across, AIR.along);
    this.#made.type = THREE.HalfFloatType;
    this.#made.format = THREE.RGBAFormat;
    this.#made.generateMipmaps = false;
  }

  /**
   * The beam's volume: its opening's light worked out, its place in the lamps' space set (it moves with their place, never in it). Made again, it takes
   * the place of the one before.
   */
  async makeBeam(renderer: WebGPURenderer, o: SkyBeam): Promise<void> {
    const device = getWebGpuDevice(renderer);
    const half = o.radius * AIR.margin;
    const a0 = o.source - AIR.above;
    const a1 = o.source + o.long;
    const softest = o.long / a1;
    const hole = openingLight(half, o.radius, o.opening, 0.025, o.size * softest);
    const way = o.way.clone().normalize();
    const side = new THREE.Vector3(0, 0, 1).cross(way).normalize();
    const up = way.clone().cross(side).normalize();
    const source = o.at.clone().addScaledVector(way, -o.source);
    const k = half / o.source;
    const data = new Float32Array(24);
    data.set([...source.toArray(), o.source, ...side.clone().multiplyScalar(k).toArray(), 0, ...up.clone().multiplyScalar(k).toArray(), o.glow.near, ...way.toArray(), o.glow.over, a0, a1, softest, o.depth]);
    const module = device.createShaderModule({ label: "beam air", code: BEAM_AIR });
    const pipeline = await device.createComputePipelineAsync({ label: "beam air", layout: "auto", compute: { module, entryPoint: "main" } });
    const uniforms = device.createBuffer({ label: "beam air", size: data.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const holeTex = device.createTexture({ label: "opening", size: [MASK, MASK, MASK_SLICES], dimension: "3d", format: "r8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: holeTex }, hole, { bytesPerRow: MASK, rowsPerImage: MASK }, [MASK, MASK, MASK_SLICES]);
    const made = gpuTextureOf(renderer, this.#made);
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniforms } }, { binding: 1, resource: holeTex.createView() }, { binding: 2, resource: device.createSampler({ magFilter: "linear", minFilter: "linear" }) }, { binding: 3, resource: made.createView() }],
    });
    // Set only now: until it is all made, what is drawn is the one before.
    this.glow.value.set(o.glow.halo, o.glow.wide);
    const row = (v: THREE.Vector3, add = 0): [number, number, number, number] => [v.x, v.y, v.z, add - v.dot(source)];
    this.beam.value.set(...row(side.clone().multiplyScalar(1 / k)), ...row(up.clone().multiplyScalar(1 / k)), ...row(way.clone().multiplyScalar(1 / (a1 - a0)), -a0 / (a1 - a0)), ...row(way));
    this.#free();
    this.#pass = { device, pipeline, group, uniforms, data, hole: holeTex };
    // All of it is worked out on the next update.
    this.#at = Number.NaN;
  }

  /** The arguments an airShading.ts function takes of it, by name. */
  args() {
    const vol = texture3D(this.#volume);
    const haze = texture3D(this.#made as never);
    return { vol, volS: sampler(vol), haze, hazeS: sampler(haze), bm: this.beam, vm: this.matrix, air: this.air, specks: this.specks, glow: this.glow };
  }

  /**
   * The air at `time` (s), `uneven` 0 for an even one with no beam (nothing is worked out). A quarter of the volume a frame, in turn: the haze
   * moves a few centimetres a second, well under a texel in four frames; all of it after a jump of the clock.
   */
  update(time: number, uneven: number): void {
    this.air.value.y = uneven;
    const p = this.#pass;
    if (!p || uneven <= 0 || time === this.#at) return;
    const jump = !(Math.abs(time - this.#at) < 0.6);
    this.#at = time;
    const slab = AIR.along / SLABS;
    const first = jump ? 0 : this.#slab * slab;
    this.#slab = jump ? 0 : (this.#slab + 1) % SLABS;
    p.data.set([time, this.wisps.broad, this.wisps.thin, first], 20);
    p.device.queue.writeBuffer(p.uniforms, 0, p.data);
    const enc = p.device.createCommandEncoder({ label: "beam air" });
    const pass = enc.beginComputePass({ label: "beam air", timestampWrites: this.timing?.() });
    pass.setPipeline(p.pipeline);
    pass.setBindGroup(0, p.group);
    pass.dispatchWorkgroups(AIR.across / 4, AIR.across / 4, (jump ? AIR.along : slab) / 4);
    pass.end();
    p.device.queue.submit([enc.finish()]);
  }
  /** Where to time its pass, for whoever measures it. */
  timing: (() => GPUComputePassTimestampWrites | undefined) | null = null;

  dispose(): void {
    this.#volume.dispose();
    this.#made.dispose();
    this.#free();
  }
  #free(): void {
    this.#pass?.hole.destroy();
    this.#pass?.uniforms.destroy();
  }
}
