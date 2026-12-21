// A low mist in one slanted beam: shaders/beam_volume.wgsl sums the
// streamed volume along each pixel's ray in the beam's light and the fill's, hidden by the render's depth, with its image in the water;
// shaders/beam_layer.wgsl blurs it by the lens, spreads its specks and makes the layer (light, veil). The density through the shared core.
import coreWgsl from "../../../vendor/boa-ray/crates/boa-ray-gpu/src/volume_core.wgsl?raw";
import drawWgsl from "./shaders/beam_volume.wgsl?raw";
import layerWgsl from "./shaders/beam_layer.wgsl?raw";
import type { GpuVolumeGrid } from "./volumeGrid.ts";
import { boxSolid, volumeBox, type V2, type V3 } from "./vec.ts";

/** The drawing as data: the camera, the lamps, the boxes and the water */
export interface BeamVolumeShot {
  camera: { eye: V3; fwd: V3; right: V3; up: V3; foc: number; sx: number; sy: number; lensRadius: number; focus: number };
  beam: { pos: V3; across: V3; along: V3; back: V3; half: V2; distance: number; e: number; size: number; soft: number; color: V3; brighter: number };
  fill: { color: V3; brighter: number };
  boxes: number[][];
  forward: number;
  forwardShare: number;
  reflection: number;
  reflectionBlur: number;
  reflectionRipple: number;
  seed: number;
  pace: number;
  amount: number;
  veil: number;
  shoulder: number;
  fillLight: number;
  /** One droplet's fill weight at a metre, and how many to a pixel are enough not to spread */
  one: number;
  enough: number;
  near: V3;
  first: number;
  last: number;
  /** The render's depth along the lens's axis, m, a float a pixel (its size is the shot's) */
  depth?: string;
  width: number;
  height: number;
}

export interface BeamVolumeTimings {
  draw?: GPUComputePassTimestampWrites;
  layer?: GPUComputePassTimestampWrites;
}

const SIGMAS = [1, 2, 4, 8].map((r) => Math.sqrt(r * (r + 1)));

export class BeamVolumeLayer {
  readonly device: GPUDevice;
  readonly shot: BeamVolumeShot;
  readonly width: number;
  readonly height: number;
  readonly drawn: GPUTexture;
  readonly layer: GPUTexture;
  step = 0.75;
  private readonly grid: GpuVolumeGrid;
  private readonly levels: GPUTexture[];
  private readonly tmp: GPUTexture;
  private readonly shotBuf: GPUBuffer;
  private readonly gridBuf: GPUBuffer;
  private readonly solidBuf: GPUBuffer;
  private readonly depthBuf: GPUBuffer;
  private readonly layerBufs: GPUBuffer[];
  private readonly draw: GPUComputePipeline;
  private readonly blurX: GPUComputePipeline;
  private readonly blurY: GPUComputePipeline;
  private readonly final: GPUComputePipeline;
  private drawGroup: GPUBindGroup | null = null;
  private drawData: GPUBuffer | null = null;
  private readonly blurGroups: GPUBindGroup[] = [];
  private readonly finalGroup: GPUBindGroup;
  private readonly hasDepth: boolean;

  constructor(device: GPUDevice, grid: GpuVolumeGrid, shot: BeamVolumeShot, depth: Float32Array | null) {
    this.device = device;
    this.grid = grid;
    this.shot = shot;
    this.width = shot.width;
    this.height = shot.height;
    const tex = (label: string) => device.createTexture({ label, size: [this.width, this.height], format: "rgba16float", usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC });
    this.drawn = tex("beam volume drawn");
    this.tmp = tex("beam volume blur");
    this.levels = SIGMAS.map((_, i) => tex(`beam volume level ${i + 1}`));
    this.layer = tex("beam volume layer");
    const buf = (label: string, size: number, usage: number = GPUBufferUsage.STORAGE) => device.createBuffer({ label, size: Math.max(16, Math.ceil(size / 16) * 16), usage: usage | GPUBufferUsage.COPY_DST });
    this.shotBuf = buf("beam volume shot", 16 * 16, GPUBufferUsage.UNIFORM);
    this.gridBuf = buf("beam volume grid", 80, GPUBufferUsage.UNIFORM);
    this.solidBuf = buf("beam volume solids", (shot.boxes.length + 1) * 32);
    const solids = new Float32Array((shot.boxes.length + 1) * 8);
    shot.boxes.forEach((b, i) => solids.set(boxSolid(b), i * 8));
    // the shut door
    solids.set([-0.43 + 0.429, -0.066 + 0.027, 1.0345, 1, 0.427, 0.021, 1.0225, 0], shot.boxes.length * 8);
    device.queue.writeBuffer(this.solidBuf, 0, solids);
    this.hasDepth = depth !== null && depth.length === this.width * this.height;
    this.depthBuf = buf("beam volume depth", this.hasDepth ? depth!.byteLength : 16);
    if (this.hasDepth) device.queue.writeBuffer(this.depthBuf, 0, depth!);
    this.layerBufs = [0, 1, 2, 3, 4].map((i) => buf(`beam layer ${i}`, 6 * 16, GPUBufferUsage.UNIFORM));
    const module = device.createShaderModule({ label: "beam_volume.wgsl", code: `${coreWgsl}\n${drawWgsl}` });
    this.draw = device.createComputePipeline({ label: "beam volume draw", layout: "auto", compute: { module, entryPoint: "draw" } });
    const lmod = device.createShaderModule({ label: "beam_layer.wgsl", code: layerWgsl });
    this.blurX = device.createComputePipeline({ label: "beam layer blur x", layout: "auto", compute: { module: lmod, entryPoint: "blur_x" } });
    this.blurY = device.createComputePipeline({ label: "beam layer blur y", layout: "auto", compute: { module: lmod, entryPoint: "blur_y" } });
    this.final = device.createComputePipeline({ label: "beam layer", layout: "auto", compute: { module: lmod, entryPoint: "layer" } });
    const s = shot;
    const lensK = s.camera.lensRadius * s.camera.foc * this.width;
    for (let i = 0; i < 4; i++) {
      const lb = new ArrayBuffer(6 * 16);
      const u = new Uint32Array(lb), f = new Float32Array(lb);
      u.set([this.width, this.height, 0, i], 0);
      f.set(SIGMAS, 4);
      f.set([lensK, 1 / s.camera.focus, s.one, s.enough], 8);
      f.set([s.amount, s.veil, s.shoulder, s.fillLight], 12);
      f.set([...s.beam.color, s.beam.brighter], 16);
      f.set([...s.fill.color, s.fill.brighter], 20);
      device.queue.writeBuffer(this.layerBufs[i]!, 0, lb);
      // level i+1: from the drawn picture across into tmp, then down into the level
      this.blurGroups.push(
        device.createBindGroup({ layout: this.blurX.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.layerBufs[i]! } }, { binding: 1, resource: this.drawn.createView() }, { binding: 2, resource: this.tmp.createView() }] }),
        device.createBindGroup({ layout: this.blurY.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.layerBufs[i]! } }, { binding: 1, resource: this.tmp.createView() }, { binding: 2, resource: this.levels[i]!.createView() }] }),
      );
      if (i === 0) device.queue.writeBuffer(this.layerBufs[4]!, 0, lb);
    }
    this.finalGroup = device.createBindGroup({ layout: this.final.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.layerBufs[4]! } }, { binding: 1, resource: this.drawn.createView() }, { binding: 2, resource: this.layer.createView() },
      ...this.levels.map((t, i) => ({ binding: 3 + i, resource: t.createView() })),
    ] });
  }

  encode(encoder: GPUCommandEncoder, frame: number, timings: BeamVolumeTimings = {}): void {
    const s = this.shot, c = s.camera, b = s.beam;
    const idx = this.grid.index;
    const { lo, hi } = volumeBox(idx);
    const sb = new ArrayBuffer(16 * 16);
    const fl = new Float32Array(sb), u = new Uint32Array(sb);
    fl.set([...c.eye, 0, ...c.fwd, 0, ...c.right, 0, ...c.up, 0, c.foc, c.sx, c.sy, this.step * idx.cell], 0);
    u.set([this.width, this.height, s.boxes.length + 1, this.hasDepth ? 1 : 0], 20);
    fl.set([...b.pos, b.e], 24);
    fl.set([...b.across, b.half[0]], 28);
    fl.set([...b.along, b.half[1]], 32);
    fl.set([...b.back, b.distance], 36);
    fl.set([b.size, b.soft, s.forward, s.forwardShare], 40);
    fl.set([s.reflection, s.reflectionBlur, s.reflectionRipple, s.seed], 44);
    fl.set([(frame * s.pace) / 30, 0, 0, 0], 48);
    fl.set([lo[0], lo[1], lo[2], frame], 52);
    fl.set([hi[0], hi[1], hi[2], -0.095], 56);
    fl.set([s.near[0], s.near[1], s.near[2], 0], 60);
    this.device.queue.writeBuffer(this.shotBuf, 0, sb);
    this.device.queue.writeBuffer(this.gridBuf, 0, this.grid.header);
    if (this.drawData !== this.grid.data) { this.drawGroup = null; this.drawData = this.grid.data; }
    this.drawGroup ??= this.device.createBindGroup({ layout: this.draw.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.shotBuf } }, { binding: 1, resource: { buffer: this.gridBuf } }, { binding: 2, resource: { buffer: this.grid.data } },
      { binding: 3, resource: { buffer: this.solidBuf } }, { binding: 4, resource: { buffer: this.depthBuf } }, { binding: 5, resource: this.drawn.createView() },
    ] });
    const gx = Math.ceil(this.width / 8), gy = Math.ceil(this.height / 8);
    {
      const pass = encoder.beginComputePass({ label: "beam volume draw", timestampWrites: timings.draw });
      pass.setPipeline(this.draw);
      pass.setBindGroup(0, this.drawGroup);
      pass.dispatchWorkgroups(gx, gy);
      pass.end();
    }
    {
      const pass = encoder.beginComputePass({ label: "beam volume layer", timestampWrites: timings.layer });
      for (let i = 0; i < 4; i++) {
        pass.setPipeline(this.blurX);
        pass.setBindGroup(0, this.blurGroups[i * 2]!);
        pass.dispatchWorkgroups(gx, gy);
        pass.setPipeline(this.blurY);
        pass.setBindGroup(0, this.blurGroups[i * 2 + 1]!);
        pass.dispatchWorkgroups(gx, gy);
      }
      pass.setPipeline(this.final);
      pass.setBindGroup(0, this.finalGroup);
      pass.dispatchWorkgroups(gx, gy);
      pass.end();
    }
  }
}
