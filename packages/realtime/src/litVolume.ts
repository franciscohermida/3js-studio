// Steam (or any thin volume of droplets) from a streamed volume, drawn one of two ways:
// - as a layer to composite, by a shot's own lamps: shaders/lit_volume.wgsl sums the density along each pixel's ray in the light of a
//   cache of the shot's own lamps (past its boards and the door's boxes), with its image in the water; shaders/volume_layer.wgsl takes
//   it to the frame (the speck spread, each lamp group's ceiling, colour and level, the veil);
// - lit by a scene's lamps (`LitVolumeFrame.scene`): the cache holds what the scene's lamps (lamps.ts' table, their keys, lobes and
//   occluders: the same light the water has) scatter toward the eye in each cell, the march dims it by the steam before it, and the
//   layer passes the light and what the steam lets through as they are. Single scattering: no lamp's light is dimmed by the steam on
//   its way in.
// The density is read through the shared core (boa-ray's crates/boa-ray-gpu/src/volume_core.wgsl) from a GpuVolumeGrid.
//
// Everything is in the volume's own space (Max's: Z up, metres): the camera given here is the shot's camera in that space.
import coreWgsl from "../../../vendor/boa-ray/crates/boa-ray-gpu/src/volume_core.wgsl?raw";
import litWgsl from "./shaders/lit_volume.wgsl?raw";
import layerWgsl from "./shaders/volume_layer.wgsl?raw";
import type { GpuVolumeGrid } from "./volumeGrid.ts";
import { at, boxSolid, v3, volumeBox, type V3 } from "./vec.ts";
import { FL_SOURCE } from "./shaders/lampShading.ts";

/** The steam's drawing as data : its camera, lamps, boards and boxes by frame */
export interface LitVolumeShot {
  /** Each lamp: group, x y z, width height, aim x y z, level, share thrown forward, stopped by the door, softening, beam */
  lamps: number[][];
  /** Each board: group, y, x0 x1, z0 z1 */
  boards: number[][];
  /** The door's still boxes: x0 x1 y0 y1 z0 z1 */
  boxes: number[][];
  forward: number;
  reflection: number;
  reflectionBlur: number;
  reflectionRipple: number;
  seed: number;
  level: number;
  pace: number;
  colors: number[][];
  shoulder: number[];
  amount: number;
  veil: number;
  doorLight: number;
  sill: number[][];
  /** frame, eye x y z, target x y z, focal over film width, shift x, shift y */
  camera: number[][];
  /** frame, the door's opening in degrees */
  door: number[][];
  /** frame, the light round the door */
  surround: number[][];
  light: { at: number[]; cell: number; cells: number[] };
  near: number[];
  thin: number;
  first: number;
  last: number;
}

/** A row of keys at a frame, linear between keys, held past the ends (the simulator's Cfg::at) */
export function keyAt(rows: number[][], frame: number): number[] {
  const first = rows[0] ?? [frame];
  const last = rows[rows.length - 1] ?? first;
  if (frame <= at(first, 0)) return first.slice(1);
  if (frame >= at(last, 0)) return last.slice(1);
  for (let i = 0; i < rows.length - 1; i++) {
    const a = rows[i]!, b = rows[i + 1]!;
    if (frame >= at(a, 0) && frame <= at(b, 0)) {
      const t = (frame - at(a, 0)) / (at(b, 0) - at(a, 0) || 1);
      return a.slice(1).map((v, k) => v + (at(b, k + 1) - v) * t);
    }
  }
  return last.slice(1);
}

export interface FilmCamera {
  eye: V3;
  fwd: V3;
  right: V3;
  up: V3;
  foc: number;
  sx: number;
  sy: number;
}

/** The shot's camera at a frame: forward, right level with the water, up */
export function filmCamera(shot: Pick<LitVolumeShot, "camera">, frame: number): FilmCamera {
  const c = keyAt(shot.camera, frame);
  const eye = v3(c, 0), tgt = v3(c, 3);
  const n = (v: V3): V3 => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };
  const fwd = n([tgt[0] - eye[0], tgt[1] - eye[1], tgt[2] - eye[2]]);
  const right = n([fwd[1], -fwd[0], 0]);
  const up: V3 = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
  return { eye, fwd, right, up, foc: at(c, 6), sx: at(c, 7), sy: at(c, 8) };
}

/** The door's slab at an opening in degrees: centre and cos, half sizes and sin */
function slab(angle: number): number[] {
  const a = (-angle * Math.PI) / 180, s = Math.sin(a), c = Math.cos(a);
  const l0 = 0.429, l1 = 0.027;
  return [-0.43 + l0 * c - l1 * s, -0.066 + l0 * s + l1 * c, 1.0345, c, 0.427, 0.021, 1.0225, s];
}

export interface LitVolumeFrame {
  frame: number;
  /** Override the shot's camera (in the volume's space) */
  camera?: FilmCamera;
  /** Levels of the three lamp groups; the shot's for the frame when not given */
  levels?: [number, number, number];
  /**
   * Lit by a scene's lamps instead of the shot's own: the lamp table on the GPU (lamps.ts' layout), its lamp rows, its occluders'
   * first row and count, the phase's anisotropy, the steam's extinction per unit of the grid's density (its albedo 1), and a point
   * light (the fog's sphere light: its place, intensity in W/sr and shadow mask).
   */
  scene?: { table: GPUTexture; rows: number; occStart: number; occCount: number; g: number; density: number; point?: { at: V3; intensity: V3; mask: number } };
}

export interface LitVolumeTimings {
  light?: GPUComputePassTimestampWrites;
  draw?: GPUComputePassTimestampWrites;
  layer?: GPUComputePassTimestampWrites;
}

/** The spread (three running means of 5, 5 and 7 pixels) as one kernel, middle out */
function spreadKernel(): Float32Array {
  let k = [1];
  for (const n of [5, 5, 7]) {
    const out = new Array(k.length + n - 1).fill(0);
    k.forEach((a, i) => { for (let j = 0; j < n; j++) out[i + j] += a / n; });
    k = out;
  }
  const mid = (k.length - 1) / 2;
  const w = new Float32Array(16);
  for (let i = 0; i <= mid; i++) w[i] = at(k, mid + i);
  return w;
}

export class LitVolumeLayer {
  readonly device: GPUDevice;
  readonly shot: LitVolumeShot;
  readonly width: number;
  readonly height: number;
  /** What the volume gives each lamp group (rgb) and its solid share (a), as drawn */
  readonly drawn: GPUTexture;
  /** The layer: light (rgb) and veil (a) */
  readonly layer: GPUTexture;
  /** Step along the rays, in cells of the volume (0.75 a cell when not set) */
  step = 0.75;
  /** Work the lamps' light out again every this many frames (the camera and the door move; 1: every frame) */
  lightEvery = 1;
  /** Work it out over this many frames, a share of its cells each, so no one frame pays for all of it (1: all at once) */
  lightSplit = 2;

  private readonly grid: GpuVolumeGrid;
  private readonly mid: GPUTexture;
  private readonly shotBuf: GPUBuffer;
  private readonly gridBuf: GPUBuffer;
  private readonly lampBuf: GPUBuffer;
  private readonly boardBuf: GPUBuffer;
  private readonly solidBuf: GPUBuffer;
  private readonly lightA: GPUBuffer;
  private readonly lightB: GPUBuffer;
  private readonly lightRaw: GPUBuffer;
  private readonly layerBuf: GPUBuffer;
  private readonly pipes: Record<"light_cache" | "light_scene" | "smooth_ab" | "smooth_ba" | "draw", GPUComputePipeline>;
  private readonly spreadX: GPUComputePipeline;
  private readonly spreadY: GPUComputePipeline;
  private litGroup: GPUBindGroup | null = null;
  private litData: GPUBuffer | null = null;
  private readonly spreadGroup: GPUBindGroup;
  private readonly layerGroup: GPUBindGroup;
  private lightDone = false;
  private lastFrame = Number.NaN;
  private lastLit = -1;
  private ticks = 0;

  constructor(device: GPUDevice, grid: GpuVolumeGrid, shot: LitVolumeShot, width: number, height: number) {
    this.device = device;
    this.grid = grid;
    this.shot = shot;
    this.width = width;
    this.height = height;
    const tex = (label: string) => device.createTexture({ label, size: [width, height], format: "rgba16float", usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC });
    this.drawn = tex("lit volume drawn");
    this.mid = tex("lit volume spread");
    this.layer = tex("lit volume layer");
    const buf = (label: string, size: number, usage: number = GPUBufferUsage.STORAGE) => device.createBuffer({ label, size: Math.max(16, Math.ceil(size / 16) * 16), usage: usage | GPUBufferUsage.COPY_DST });
    this.shotBuf = buf("lit volume shot", 17 * 16, GPUBufferUsage.UNIFORM);
    this.gridBuf = buf("lit volume grid", 80, GPUBufferUsage.UNIFORM);
    this.layerBuf = buf("lit volume layer", 8 * 16 + 64, GPUBufferUsage.UNIFORM);
    const lamps = new Float32Array(Math.max(1, shot.lamps.length) * 16);
    shot.lamps.forEach((l, i) => lamps.set([...Array.from({ length: 14 }, (_, k) => at(l, k)), 0, 0], i * 16));
    this.lampBuf = buf("lit volume lamps", lamps.byteLength);
    device.queue.writeBuffer(this.lampBuf, 0, lamps);
    const boards = new Float32Array(Math.max(1, shot.boards.length) * 8);
    shot.boards.forEach((b, i) => boards.set([...Array.from({ length: 6 }, (_, k) => at(b, k)), 0, 0], i * 8));
    this.boardBuf = buf("lit volume boards", boards.byteLength);
    device.queue.writeBuffer(this.boardBuf, 0, boards);
    this.solidBuf = buf("lit volume solids", (shot.boxes.length + 1) * 32);
    const [nx, ny, nz] = v3(shot.light.cells);
    const cells = nx * ny * nz;
    this.lightA = buf("lit volume light a", cells * 16);
    this.lightB = buf("lit volume light b", cells * 16);
    this.lightRaw = buf("lit volume light worked out", cells * 16);
    const module = device.createShaderModule({ label: "lit_volume.wgsl", code: [coreWgsl, FL_SOURCE.fl_row, FL_SOURCE.fl_blocked, FL_SOURCE.fl_beam, FL_SOURCE.fl_sent, litWgsl].join("\n") });
    const pipe = (entryPoint: string) => device.createComputePipeline({ label: `lit volume ${entryPoint}`, layout: "auto", compute: { module, entryPoint } });
    this.pipes = { light_cache: pipe("light_cache"), light_scene: pipe("light_scene"), smooth_ab: pipe("smooth_ab"), smooth_ba: pipe("smooth_ba"), draw: pipe("draw") };
    const lmod = device.createShaderModule({ label: "volume_layer.wgsl", code: layerWgsl });
    this.spreadX = device.createComputePipeline({ label: "volume layer spread", layout: "auto", compute: { module: lmod, entryPoint: "spread_x" } });
    this.spreadY = device.createComputePipeline({ label: "volume layer", layout: "auto", compute: { module: lmod, entryPoint: "spread_y_and_layer" } });
    this.spreadGroup = device.createBindGroup({ layout: this.spreadX.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.layerBuf } }, { binding: 1, resource: this.drawn.createView() }, { binding: 2, resource: this.mid.createView() },
    ] });
    this.layerGroup = device.createBindGroup({ layout: this.spreadY.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.layerBuf } }, { binding: 1, resource: this.drawn.createView() }, { binding: 3, resource: this.mid.createView() }, { binding: 4, resource: this.layer.createView() },
    ] });
  }

  /** The shot's lamp levels at a frame: through the door (gone while it is shut), round it, under it */
  filmLevels(frame: number): [number, number, number] {
    const opening = at(keyAt(this.shot.door, frame), 0) / 37;
    const surround = at(keyAt(this.shot.surround, frame), 0);
    const sill = at(keyAt(this.shot.sill, frame), 0);
    return [this.shot.doorLight * Math.min(1, opening / 0.03), surround, sill];
  }

  private group(pipe: GPUComputePipeline, withOut: boolean, table?: GPUTexture): GPUBindGroup {
    const entries: GPUBindGroupEntry[] = [
      { binding: 0, resource: { buffer: this.shotBuf } },
      { binding: 1, resource: { buffer: this.gridBuf } },
      { binding: 2, resource: { buffer: this.grid.data } },
      { binding: 3, resource: { buffer: this.lampBuf } },
      { binding: 4, resource: { buffer: this.boardBuf } },
      { binding: 5, resource: { buffer: this.solidBuf } },
      { binding: 6, resource: { buffer: this.lightA } },
      { binding: 7, resource: { buffer: this.lightB } },
      { binding: 9, resource: { buffer: this.lightRaw } },
    ];
    if (withOut) entries.push({ binding: 8, resource: this.drawn.createView() });
    if (table) entries.push({ binding: 10, resource: table.createView() });
    const layout = pipe.getBindGroupLayout(0);
    // "auto" layouts keep only what each entry point uses
    const used = new Set<number>(pipe === this.pipes.draw ? [0, 1, 2, 5, 6, 8] : pipe === this.pipes.light_cache ? [0, 3, 4, 5, 9] : pipe === this.pipes.light_scene ? [0, 9, 10] : pipe === this.pipes.smooth_ab ? [0, 7, 9] : [0, 6, 7, 9]);
    return this.device.createBindGroup({ layout, entries: entries.filter((e) => used.has(e.binding)) });
  }

  /** Encodes the frame: the lamps' light (when due), the march, the layer. The grid must hold the frame already. */
  encode(encoder: GPUCommandEncoder, f: LitVolumeFrame, timings: LitVolumeTimings = {}): void {
    const s = this.shot;
    const cam = f.camera ?? filmCamera(s, f.frame);
    const angle = at(keyAt(s.door, f.frame), 0);
    const open = Math.min(angle / 37, 1);
    const levels = f.levels ?? this.filmLevels(f.frame);
    const solids = new Float32Array((s.boxes.length + 1) * 8);
    s.boxes.forEach((b, i) => solids.set(boxSolid(b), i * 8));
    solids.set(slab(angle), s.boxes.length * 8);
    const q = this.device.queue;
    q.writeBuffer(this.solidBuf, 0, solids);
    const idx = this.grid.index;
    const { lo, hi } = volumeBox(idx);
    const t = (f.frame * s.pace) / 30;
    const sb = new ArrayBuffer(17 * 16);
    const fl = new Float32Array(sb), u = new Uint32Array(sb);
    fl.set([...cam.eye, 0, ...cam.fwd, 0, ...cam.right, 0, ...cam.up, 0, cam.foc, cam.sx, cam.sy, this.step * idx.cell], 0);
    u.set([this.width, this.height, s.lamps.length, s.boards.length], 20);
    const sc = f.scene;
    // Lit by a scene's lamps, the march's weight is the steam's extinction per unit of density.
    fl.set([s.forward, open, t, sc ? sc.density : s.level], 24);
    fl.set([s.reflection, s.reflectionBlur, s.reflectionRipple, s.seed], 28);
    u.set([...v3(s.light.cells), s.boxes.length + 1], 32);
    fl.set([...v3(s.light.at), s.light.cell], 36);
    fl.set([hi[0], hi[1], hi[2], 0], 40);
    fl.set([lo[0], lo[1], lo[2], f.frame], 44);
    fl.set([...v3(s.near), 0], 48);
    // The first frame, a jump, or a change of what lights it (the shot's lamps, a scene's) works it all out; then a share a frame, the
    // shares in turn by the layer's own count (a held frame keeps them all coming round).
    const lit = sc ? 1 : 0;
    const fresh = !this.lightDone || Math.abs(f.frame - this.lastFrame) > 1 || lit !== this.lastLit;
    const split = fresh ? 1 : Math.max(1, this.lightSplit);
    u.set([split, split > 1 ? this.ticks % split : 0, 0, 0], 52);
    this.ticks++;
    this.lastLit = lit;
    fl.set(sc ? [sc.rows, sc.occStart, sc.occCount, sc.g] : [0, 0, 0, 0], 56);
    const pt = sc?.point;
    fl.set(pt ? [...pt.at, pt.mask] : [0, 0, 0, 0], 60);
    fl.set(pt ? [...pt.intensity, 0] : [0, 0, 0, 0], 64);
    this.lastFrame = f.frame;
    q.writeBuffer(this.shotBuf, 0, sb);
    q.writeBuffer(this.gridBuf, 0, this.grid.header);
    const lb = new ArrayBuffer(8 * 16 + 64);
    const lf = new Float32Array(lb), lu = new Uint32Array(lb);
    lu.set([this.width, this.height, 8, 0], 0);
    if (sc) {
      // Lit by a scene's lamps: the light (rgb, one channel each) and what the steam lets through (exp of minus its optical depth), as they are.
      lf.set([1, 1, 1, 1], 4);
      lf.set([1e30, 1e30, 1e30, 1], 8);
      [[1, 0, 0], [0, 1, 0], [0, 0, 1]].forEach((c, i) => lf.set([...c, 0], 12 + i * 4));
      lf.set([0, 0, 0, 0], 24);
    } else {
      lf.set([levels[0], levels[1], levels[2], s.amount], 4);
      lf.set([...v3(s.shoulder), s.veil], 8);
      s.colors.forEach((c, i) => lf.set([...v3(c), 0], 12 + i * 4));
      lf.set([s.thin, 0, 0, 0], 24);
    }
    lf.set(spreadKernel(), 28);
    q.writeBuffer(this.layerBuf, 0, lb);
    if (this.litData !== this.grid.data) { this.litGroup = null; this.litData = this.grid.data; }

    const [cx, cy, cz] = v3(s.light.cells);
    if (this.lightEvery <= 1 || f.frame % this.lightEvery === 0 || !this.lightDone) {
      const pass = encoder.beginComputePass({ label: "lit volume light", timestampWrites: timings.light });
      const lightPipe = sc ? this.pipes.light_scene : this.pipes.light_cache;
      pass.setPipeline(lightPipe);
      pass.setBindGroup(0, this.group(lightPipe, false, sc?.table));
      pass.dispatchWorkgroups(Math.ceil(cx / 4), Math.ceil(cy / 4), Math.ceil(cz / 4));
      for (const p of [this.pipes.smooth_ab, this.pipes.smooth_ba, this.pipes.smooth_ab, this.pipes.smooth_ba]) {
        // twice each way: a to b to a (the second pair keeps the result in a)
        pass.setPipeline(p);
        pass.setBindGroup(0, this.group(p, false));
        pass.dispatchWorkgroups(Math.ceil(cx / 4), Math.ceil(cy / 4), Math.ceil(cz / 4));
        if (p === this.pipes.smooth_ba) break;
      }
      pass.end();
      this.lightDone = true;
    }
    {
      const pass = encoder.beginComputePass({ label: "lit volume draw", timestampWrites: timings.draw });
      pass.setPipeline(this.pipes.draw);
      this.litGroup ??= this.group(this.pipes.draw, true);
      pass.setBindGroup(0, this.litGroup);
      pass.dispatchWorkgroups(Math.ceil(this.width / 8), Math.ceil(this.height / 8));
      pass.end();
    }
    {
      const pass = encoder.beginComputePass({ label: "lit volume layer", timestampWrites: timings.layer });
      pass.setPipeline(this.spreadX);
      pass.setBindGroup(0, this.spreadGroup);
      pass.dispatchWorkgroups(Math.ceil(this.width / 8), Math.ceil(this.height / 8));
      pass.setPipeline(this.spreadY);
      pass.setBindGroup(0, this.layerGroup);
      pass.dispatchWorkgroups(Math.ceil(this.width / 8), Math.ceil(this.height / 8));
      pass.end();
    }
  }
}
