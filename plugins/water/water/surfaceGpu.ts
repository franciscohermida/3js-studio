// The water as one surface without an edge, cooked on a GPU device the caller gives (the page's own, so what it makes is drawn
// where it is made): the idle water and the breath (tiles that repeat, gpu.ts), and the steps on two grids that follow the camera
// the mesh is made for (field.ts), a fine one ahead of the lens holding the short waves and a wide one 30 m across holding the long.
// A step is cooked wherever it lands, and each grid lets a step go before its living waves could reach its edge, so no ring is cut
// or comes back from the far side.
//
// Then the mesh for that camera (mesh.ts's rings and spokes): written straight into vertex buffers the caller draws, nothing read
// back (`draw`), or read back once for a renderer that takes its meshes from the processor (`mesh`, the vertices placed in double
// precision as the original places them).
//
// Against the original's own grid (the film's 4.1 × 6.1 m at 2 mm, wrapping at its sides) the same waves, but: waves longer than
// `longest` (3 m) are left out (a footstep's slopes there are below a thousandth of its shortest waves'), waves longer than the split
// are read from the wide grid's 1.5 cm cells, and nothing wraps. Inside the film's area, away from its faded margin, the heights differ by at most about 2 %.
import { type GridFrame, WaterField, type WaterFieldOptions } from "./field.ts";
import { SAMPLE_FIELDS, WaterGpu } from "./gpu.ts";
import { type Camera, finish, layout as layoutOf, type Layout, samplePoints } from "./mesh.ts";
import type { Step, WaterParams } from "./params.ts";
import type { Water } from "./water.ts";

const STORAGE = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;

/**
 * The grids for a surface's settings: the fine one its Grid Cell and size (the film's 2048 × 3072 at 2 mm, faded over Edge Fade at
 * its sides as the original fades its grid), the wide one 2048² at 1.5 cm (30.7 m), the waves passing from one to the other between 10
 * and 18 cm, so the wide grid's shortest are 7 cells long.
 */
export function fieldOptionsFor(p: WaterParams): WaterFieldOptions {
  const [x0, x1, y0, y1] = p.domain;
  const nx = Math.round((x1 - x0) / p.cell);
  const ny = Math.round((y1 - y0) / p.cell);
  return {
    fine: { cells: [nx, ny], cell: p.cell, fade: p.margin },
    wide: { cells: [2048, 2048], cell: 0.015, fade: 1.0 },
    split: [0.1, 0.18],
    longest: 3,
    fadeOut: 1.5,
    shareScratch: true,
  };
}

/** A frame's corner on whole cells of its own axes, so the grid's samples stay where they were as it moves. */
function snap(o: [number, number], th: number, d: number): GridFrame {
  const c = Math.cos(th);
  const s = Math.sin(th);
  const a = Math.round((o[0] * c + o[1] * s) / d) * d;
  const b = Math.round((-o[0] * s + o[1] * c) / d) * d;
  return { origin: [a * c - b * s, a * s + b * c], rotation: th };
}

/**
 * Where the grids lie for a camera: the fine one long along the camera's aim (turned in quarter turns, so a camera looking along
 * the water's Y has it as the film's area lay), from `behind` metres behind the point under the lens to its length ahead, as the
 * film's area lies before its lens; the wide one square about the fine one's middle, along the water's axes.
 */
export function framesFor(cam: Camera, o: WaterFieldOptions, behind = 0.65): { fine: GridFrame; wide: GridFrame } {
  const [cx, cy, , ax, ay] = cam;
  const a = Math.atan2(ay - cy, ax - cx);
  const turn = Math.PI / 2;
  const th = Math.round((a - Math.PI / 2) / turn) * turn;
  const Lx = o.fine.cells[0] * o.fine.cell;
  const Ly = o.fine.cells[1] * o.fine.cell;
  const u = [Math.cos(th), Math.sin(th)] as const;
  const v = [-Math.sin(th), Math.cos(th)] as const;
  const c = [cx + v[0] * (Ly / 2 - behind), cy + v[1] * (Ly / 2 - behind)] as const;
  const fine = snap([c[0] - (u[0] * Lx) / 2 - (v[0] * Ly) / 2, c[1] - (u[1] * Lx) / 2 - (v[1] * Ly) / 2], th, o.fine.cell);
  const W = o.wide.cells[0] * o.wide.cell;
  const H = o.wide.cells[1] * o.wide.cell;
  return { fine, wide: snap([c[0] - W / 2, c[1] - H / 2], 0, o.wide.cell) };
}

// ---- Each vertex's height and slopes: the tiles as the original samples them, the steps from both grids ------------------------
const grid = (k: 0 | 1, buffer: string, frame: string, size: string) => /* wgsl */ `
fn grid${k}(x: f32, y: f32) -> vec3<f32> {
  let fr = u.${frame};
  let sz = u.${size};
  let nx = u32(sz.x);
  let ny = u32(sz.y);
  let d = sz.z;
  let ox = x - fr.x;
  let oy = y - fr.y;
  let gu = ox * fr.z + oy * fr.w;
  let gv = -ox * fr.w + oy * fr.z;
  let edge = min(min(gu, f32(nx) * d - gu), min(gv, f32(ny) * d - gv));
  if (edge <= 0.0) { return vec3<f32>(0.0); }
  var k = clamp(edge / sz.w, 0.0, 1.0);
  k = k * k * (3.0 - 2.0 * k);
  let uu = gu / d;
  let vv = gv / d;
  let fi = floor(uu);
  let fj = floor(vv);
  let wx = cr(uu - fi);
  let wy = cr(vv - fj);
  let i = i32(fi);
  let j = i32(fj);
  let N = nx * ny;
  var o = vec3<f32>(0.0);
  for (var b = 0; b < 4; b++) {
    let row = wrap(j + b - 1, ny) * nx;
    for (var a = 0; a < 4; a++) {
      let w = wx[a] * wy[b];
      let idx = row + wrap(i + a - 1, nx);
      let hx = ${buffer}[idx];
      o += w * vec3(hx.x, hx.y, ${buffer}[N + idx].x);
    }
  }
  // Its slopes come along its own rows and columns: turned back to the water's axes.
  return vec3(o.x, o.y * fr.z - o.z * fr.w, o.y * fr.w + o.z * fr.z) * k;
}`;

const SURFACE = (tiles: string) => /* wgsl */ `
const PI = 3.14159265358979;
struct U {
${SAMPLE_FIELDS}
  frame0: vec4<f32>,   // the fine grid: its corner x, y, and cos, sin of its turn
  frame1: vec4<f32>,   // the wide grid
  size0: vec4<f32>,    // cells across, cells along, a cell (m), the fade at its sides (m)
  size1: vec4<f32>,
  has: vec4<u32>,      // whether each grid has a step pressing
};
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> fine0: array<vec2<f32>>;
@group(0) @binding(2) var<storage, read> fine1: array<vec2<f32>>;
@group(0) @binding(3) var<storage, read> tiles: array<vec2<f32>>;
@group(0) @binding(4) var<storage, read> points: array<vec2<f32>>;
@group(0) @binding(5) var<storage, read_write> out: array<f32>;
@group(0) @binding(6) var<storage, read> puffs: array<f32>;
${tiles}
${grid(0, "fine0", "frame0", "size0")}
${grid(1, "fine1", "frame1", "size1")}
fn surface(x: f32, y: f32) -> vec3<f32> {
  var o = tile(0u, AMB, 3u, x / u.ambCell, y / u.ambCell);
  var bh = vec3<f32>(0.0);
  if (u.breath == 1u) { bh = breathAt(x, y); }
  var F = vec3<f32>(0.0);
  if (u.has.x == 1u) { F += grid0(x, y); }
  if (u.has.y == 1u) { F += grid1(x, y); }
  // The linear theory lets a fresh footfall grow too steep for a moment: slopes ease off toward the limit; where a ring passes
  // the breath gives way to it (the original's Surface.sample).
  let s2 = F.y * F.y + F.z * F.z;
  o += F / sqrt(1.0 + s2 / (u.maxSlope * u.maxSlope));
  let keep = 1.0 / (1.0 + (s2 + (150.0 * F.x) * (150.0 * F.x)) / (u.rings * u.rings));
  return o + bh * keep;
}
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) l: u32, @builtin(num_workgroups) nw: vec3<u32>) {
  let v = w.x * 64u + l + w.y * nw.x * 64u;
  if (v >= u.vertices) { return; }
  var s = vec3<f32>(0.0);
  for (var k = 0u; k < u.sub; k++) {
    let p = points[v * u.sub + k];
    s += surface(p.x, p.y) / f32(u.sub);
  }
  out[v * 3u] = s.x;
  out[v * 3u + 1u] = s.y;
  out[v * 3u + 2u] = s.z;
}
`;

// ---- The mesh made on the GPU: each vertex's place and normal from its height and slopes (mesh.ts `finish`) ---------------------
const FINISH = /* wgsl */ `
struct U { vertices: u32, sub: u32, _a: u32, _b: u32, cx: f32, cy: f32, scale: f32, f0: f32, f1: f32, _c: f32, _d: f32, _e: f32 };
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> hss: array<f32>;
@group(0) @binding(2) var<storage, read> points: array<vec2<f32>>;
@group(0) @binding(3) var<storage, read_write> positions: array<f32>;
@group(0) @binding(4) var<storage, read_write> normals: array<f32>;
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) l: u32, @builtin(num_workgroups) nw: vec3<u32>) {
  let v = w.x * 64u + l + w.y * nw.x * 64u;
  if (v >= u.vertices) { return; }
  // The vertex is its sight line's middle: its points lie evenly either side of it.
  var p = vec2<f32>(0.0);
  for (var k = 0u; k < u.sub; k++) { p += points[v * u.sub + k]; }
  p /= f32(u.sub);
  let R = length(p - vec2(u.cx, u.cy));
  // Far off the waves calm, and past Flat From only the normals carry them (seen edge on, height leaves a comb).
  let calm = 1.0 - clamp((R - 8.0) / 12.0, 0.0, 1.0);
  let flat = 1.0 - clamp((R - u.f0) / (u.f1 - u.f0), 0.0, 1.0);
  let h = hss[v * 3u] * calm * flat;
  let sx = hss[v * 3u + 1u] * calm;
  let sy = hss[v * 3u + 2u] * calm;
  positions[v * 3u] = p.x * u.scale;
  positions[v * 3u + 1u] = p.y * u.scale;
  positions[v * 3u + 2u] = h * u.scale;
  let n = 1.0 / sqrt(sx * sx + sy * sy + 1.0);
  normals[v * 3u] = -sx * n;
  normals[v * 3u + 1u] = -sy * n;
  normals[v * 3u + 2u] = n;
}
`;

function groups(threads: number): [number, number] {
  const g = Math.ceil(threads / 64);
  return g <= 32768 ? [g, 1] : [32768, Math.ceil(g / 32768)];
}

/** A mesh's layout for a camera, its sample points on the GPU and room for their heights. */
interface Held {
  key: string;
  layout: Layout;
  points: GPUBuffer;
  hss: GPUBuffer;
  read: GPUBuffer | null;
}

/** What a cook took, milliseconds: the processor's part (layout, phases, tiles' spectra) and until the GPU was done. */
export interface SurfaceTimes {
  layout: number;
  processor: number;
  gpu: number;
  finish: number;
  total: number;
}

/** Where the vertices go when drawn on the GPU: two buffers of (vertices + 1) × 3 floats, and metres to the caller's units. */
export interface DrawTarget {
  positions: GPUBuffer;
  normals: GPUBuffer;
  /** Positions are multiplied by this (1 / metres per unit). */
  scale: number;
}

export class SurfaceGpu {
  readonly device: GPUDevice;
  /** The settings, the idle water's and the breath's tiles, and the door the draught reads. */
  readonly water: Water;
  readonly tiles: WaterGpu;
  readonly field: WaterField;
  readonly options: WaterFieldOptions;
  #surface: GPUComputePipeline;
  #finish: GPUComputePipeline;
  #u: GPUBuffer;
  #fu: GPUBuffer;
  #held = new Map<string, Held>();
  /** Where the grids lay at the last cook. */
  frames: { fine: GridFrame; wide: GridFrame } | null = null;

  constructor(device: GPUDevice, water: Water, options: WaterFieldOptions = fieldOptionsFor(water.p)) {
    this.device = device;
    this.water = water;
    this.options = options;
    const cells = options.fine.cells[0] * options.fine.cells[1] * 16;
    const limit = device.limits.maxStorageBufferBindingSize;
    if (cells > limit) throw new Error(`The steps' fine grid (${options.fine.cells.join(" × ")} cells) needs ${Math.round(cells / 2 ** 20)} MB in one buffer, more than this GPU's ${Math.round(limit / 2 ** 20)} MB: a coarser Grid Cell, or a smaller grid.`);
    this.tiles = new WaterGpu(device, water, { fine: false });
    this.field = new WaterField(device, water, options);
    const make = (label: string, code: string) => device.createComputePipeline({ label, layout: "auto", compute: { module: device.createShaderModule({ label, code }), entryPoint: "main" } });
    this.#surface = make("water surface", SURFACE(this.tiles.tilesWgsl));
    this.#finish = make("water finish", FINISH);
    this.#u = device.createBuffer({ label: "water surface settings", size: 144 + 5 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.#fu = device.createBuffer({ label: "water finish settings", size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  /** The steps, anywhere on the water. */
  setSteps(steps: Step[]): void {
    this.field.setSteps(steps);
  }

  /** The door's angle by frame for the draught (water.ts `doorTable`), or none. */
  setDoor(door: ArrayLike<number> | null): void {
    this.water.door = door;
  }

  /** A layout for a camera and spacing, kept for the next cook with the same (one per `slot`: the views', a render's, a check's). */
  #layout(slot: string, cam: Camera, coarse: number, readable: boolean): Held {
    const key = JSON.stringify([cam.map((v) => Math.round(v * 1e6)), coarse]);
    const had = this.#held.get(slot);
    if (had?.key === key && (!readable || had.read)) return had;
    if (had) this.#drop(had);
    const layout = layoutOf(cam, this.water.p, !!this.water.breath, coarse);
    return this.#hold(slot, key, layout, Float32Array.from(samplePoints(layout)), readable);
  }

  #hold(slot: string, key: string, layout: Layout, pts: Float32Array, readable: boolean): Held {
    const points = this.device.createBuffer({ label: "water points", size: Math.max(16, pts.byteLength), usage: STORAGE });
    this.device.queue.writeBuffer(points, 0, pts);
    const size = Math.max(16, Math.ceil((layout.vertices * 12) / 16) * 16);
    const hss = this.device.createBuffer({ label: "water heights", size, usage: STORAGE });
    const read = readable ? this.device.createBuffer({ label: "water heights read", size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }) : null;
    const held = { key, layout, points, hss, read };
    this.#held.set(slot, held);
    return held;
  }

  #drop(h: Held) {
    h.points.destroy();
    h.hss.destroy();
    h.read?.destroy();
  }

  /**
   * The mesh's layout for a camera and spacing (its faces and vertex count), made when either changed (`fresh`): a caller drawing it
   * makes its vertex buffers for it before `draw`.
   */
  layoutFor(cam: Camera, coarse: number, slot = "views"): { layout: Layout; fresh: boolean } {
    const before = this.#held.get(slot);
    const h = this.#layout(slot, cam, coarse, false);
    return { layout: h.layout, fresh: h !== before };
  }

  /** Encodes a cook of every vertex's height and slopes into `h.hss`: the tiles, both grids placed for the camera, the sampling. */
  #encode(encoder: GPUCommandEncoder, t: number, cam: Camera, h: Held, precise: boolean): void {
    const frames = framesFor(cam, this.options);
    this.frames = frames;
    this.field.frames(frames.fine, frames.wide);
    const pass = encoder.beginComputePass({ label: "water surface" });
    this.tiles.cookTiles(pass, t, precise);
    const has = this.field.cookBuffers(pass, t);
    const lay = h.layout;
    const u = new ArrayBuffer(144 + 5 * 16);
    new Uint8Array(u).set(new Uint8Array(this.tiles.settings(t, lay.vertices, lay.sub, false)), 0);
    const F = new Float32Array(u);
    const U = new Uint32Array(u);
    const [g0, g1] = this.field.grids;
    F.set([frames.fine.origin[0], frames.fine.origin[1], Math.cos(frames.fine.rotation), Math.sin(frames.fine.rotation)], 36);
    F.set([frames.wide.origin[0], frames.wide.origin[1], Math.cos(frames.wide.rotation), Math.sin(frames.wide.rotation)], 40);
    F.set([g0.spec.cells[0], g0.spec.cells[1], g0.spec.cell, g0.spec.fade], 44);
    F.set([g1.spec.cells[0], g1.spec.cells[1], g1.spec.cell, g1.spec.fade], 48);
    U.set([has[0] ? 1 : 0, has[1] ? 1 : 0, 0, 0], 52);
    this.device.queue.writeBuffer(this.#u, 0, u);
    const bind = this.device.createBindGroup({
      layout: this.#surface.getBindGroupLayout(0),
      entries: [this.#u, g0.gpu.fineBuffer, g1.gpu.fineBuffer, this.tiles.tilesBuffer, h.points, h.hss, this.tiles.puffsBuffer].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    pass.setPipeline(this.#surface);
    pass.setBindGroup(0, bind);
    pass.dispatchWorkgroups(...groups(lay.vertices));
    pass.end();
  }

  /**
   * The surface at time t (seconds) for a camera, drawn on the GPU: every vertex's place and normal into `target` (room for the
   * layout's vertices + 1, the centre last: `layoutFor` says how many), nothing read back. Answers, once the GPU is done, what it
   * took. `coarse` spaces the vertices wider than the film's.
   */
  draw(t: number, cam: Camera, coarse: number, target: DrawTarget, slot = "views", precise = false): Promise<SurfaceTimes> {
    const t0 = performance.now();
    const h = this.#layout(slot, cam, coarse, false);
    const t1 = performance.now();
    const encoder = this.device.createCommandEncoder({ label: "water draw" });
    this.#encode(encoder, t, cam, h, precise);
    const lay = h.layout;
    const fu = new ArrayBuffer(48);
    new Uint32Array(fu).set([lay.vertices, lay.sub]);
    new Float32Array(fu).set([lay.cx, lay.cy, target.scale, this.water.p.mesh.flat[0], this.water.p.mesh.flat[1]], 4);
    this.device.queue.writeBuffer(this.#fu, 0, fu);
    // The centre, last: flat, facing up.
    this.device.queue.writeBuffer(target.positions, lay.vertices * 12, new Float32Array([lay.cx * target.scale, lay.cy * target.scale, 0]));
    this.device.queue.writeBuffer(target.normals, lay.vertices * 12, new Float32Array([0, 0, 1]));
    const pass = encoder.beginComputePass({ label: "water finish" });
    pass.setPipeline(this.#finish);
    pass.setBindGroup(0, this.device.createBindGroup({ layout: this.#finish.getBindGroupLayout(0), entries: [this.#fu, h.hss, h.points, target.positions, target.normals].map((buffer, binding) => ({ binding, resource: { buffer } })) }));
    pass.dispatchWorkgroups(...groups(lay.vertices));
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    const t2 = performance.now();
    return this.device.queue.onSubmittedWorkDone().then(() => {
      const t3 = performance.now();
      return { layout: t1 - t0, processor: t2 - t1, gpu: t3 - t2, finish: 0, total: t3 - t0 };
    });
  }

  /**
   * The surface at time t for a camera as a mesh on the processor, for a renderer that takes it there: every vertex's height and
   * slopes read back once and the mesh finished in double precision (mesh.ts `finish`). `precise` (the default): the tiles turned
   * in double precision, as the original turns them.
   */
  async mesh(t: number, cam: Camera, coarse = 1, slot = "render", precise = true): Promise<{ positions: Float32Array; normals: Float32Array; faces: Uint32Array; layout: Layout; times: SurfaceTimes }> {
    const t0 = performance.now();
    const h = this.#layout(slot, cam, coarse, true);
    const t1 = performance.now();
    const hss = await this.#readBack(t, cam, h, precise);
    const t2 = performance.now();
    const made = finish(h.layout, this.water.p, hss.values);
    const t3 = performance.now();
    return { ...made, faces: h.layout.faces, layout: h.layout, times: { layout: t1 - t0, processor: hss.processor, gpu: t2 - t1 - hss.processor, finish: t3 - t2, total: t3 - t0 } };
  }

  /** Height and both slopes at given points (x, y pairs, metres) with the grids placed for `cam`: for checks. */
  async sample(t: number, cam: Camera, xy: Float64Array, precise = true): Promise<Float32Array> {
    const vertices = xy.length / 2;
    const layout: Layout = { cx: cam[0], cy: cam[1], blocks: [], vertices, faces: new Uint32Array(0), sub: 1 };
    const h = this.#hold("sample", "", layout, Float32Array.from(xy), true);
    try {
      return (await this.#readBack(t, cam, h, precise)).values;
    } finally {
      this.#drop(h);
      this.#held.delete("sample");
    }
  }

  async #readBack(t: number, cam: Camera, h: Held, precise: boolean): Promise<{ values: Float32Array; processor: number }> {
    const t0 = performance.now();
    const encoder = this.device.createCommandEncoder({ label: "water mesh" });
    this.#encode(encoder, t, cam, h, precise);
    encoder.copyBufferToBuffer(h.hss, 0, h.read!, 0, h.hss.size);
    this.device.queue.submit([encoder.finish()]);
    const processor = performance.now() - t0;
    await h.read!.mapAsync(GPUMapMode.READ);
    const values = new Float32Array(h.read!.getMappedRange().slice(0, h.layout.vertices * 12));
    h.read!.unmap();
    return { values, processor };
  }

  destroy(): void {
    for (const h of this.#held.values()) this.#drop(h);
    this.#held.clear();
    this.tiles.destroy();
    this.field.destroy();
    this.#u.destroy();
    this.#fu.destroy();
  }
}
