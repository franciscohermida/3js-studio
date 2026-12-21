// Dust in a beam: the Dust plugin's motes (plugins/dust, the same motes boa-ray traces as geometry), moved, lit and drawn on the GPU (shaders/dust.wgsl,
// shaders/dust_draw.wgsl). Any frame is drawn without the ones before (each mote's walk is integrated from the start in its own thread),
// so the page can start or jump anywhere. What differs from a path tracer, by name: each mote's lens blur is a disc of its circle of
// confusion, where a path tracer samples the lens; exact for a point, and it costs nothing.
import { type DustMade, makeMotes } from "../../../plugins/dust/dust/motes.ts";
import { type DustSettings, FILM } from "../../../plugins/dust/dust/settings.ts";
import dustWgsl from "./shaders/dust.wgsl?raw";
import drawWgsl from "./shaders/dust_draw.wgsl?raw";
import { at, v3, type V2, type V3 } from "./vec.ts";

export interface DustSet {
  width: number;
  height: number;
  sub: number;
  first: number;
  last: number;
  /** The Dust object's settings (the plugin's defaults where left out): the plugin makes the motes from them and the camera. */
  settings?: Partial<DustSettings>;
  haze: { cells: V2; steps: number; near: number; far: number; jitter: number[]; K: number[]; Q: number[]; W: number[]; level: number; from_depth: V2 };
  camera: { eye: V3; right: V3; up: V3; fwd: V3; f: number; N: number; D: number };
  beam: { lamp: V3; dir: V3; across: V3; along: V3; size: number; d: number; half: number; soft: number; E: number; fill: number; beam_color: V3; fill_color: V3; levels: V2 };
  look: { level: number; soft_help: number; shoulder: number; glint: number; glint_width: number; fill_light: number; amount: number; pace: number; wander: number };
  shapes: { knob: V2; casing: V3; profile_h: number[]; profile_r: number[]; depth_knob: number };
  depth?: string;
}

/** The plugin's motes for a shot: its settings filling the shot's camera's view (millimetres from the keyhole's middle, as the shot's). */
export function motesOf(set: DustSet): DustMade {
  const c = set.camera;
  return makeMotes({ ...FILM, ...set.settings }, { eye: c.eye, right: c.right, up: c.up, fwd: c.fwd, k: 36 / c.f, aspect: set.height / set.width });
}

export interface DustTimings {
  motes?: GPUComputePassTimestampWrites;
  draw?: GPURenderPassTimestampWrites;
  layer?: GPUComputePassTimestampWrites;
}

const MOTE_FLOATS = 7 * 4 + 6 * 4;

export class DustMotes {
  readonly device: GPUDevice;
  readonly set: DustSet;
  readonly width: number;
  readonly height: number;
  readonly layer: GPUTexture;
  private readonly motesTex: GPUTexture;
  private readonly hazeTex: GPUTexture;
  private readonly uni: GPUBuffer;
  private readonly drawUni: GPUBuffer;
  private readonly instances: GPUBuffer;
  private readonly count: number;
  private readonly motesAt: GPUComputePipeline;
  private readonly hazeLight: GPUComputePipeline;
  private readonly hazeAt: GPUComputePipeline;
  private readonly blob: GPURenderPipeline;
  private readonly final: GPUComputePipeline;
  private readonly groups: { motes: GPUBindGroup; hazeLight: GPUBindGroup; hazeAt: GPUBindGroup; blob: GPUBindGroup; final: GPUBindGroup };
  private hazeReady = false;

  /** The motes drawn: the plugin's. */
  readonly made: DustMade;

  constructor(device: GPUDevice, set: DustSet, depth: Float32Array, made: DustMade = motesOf(set)) {
    this.device = device;
    this.set = set;
    this.width = set.width;
    this.height = set.height;
    const w = this.width, h = this.height;
    const tex = (label: string, size: [number, number], usage: number) => device.createTexture({ label, size, format: "rgba16float", usage });
    this.motesTex = tex("dust motes", [w, h], GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING);
    this.hazeTex = tex("dust haze", [set.haze.cells[0], set.haze.cells[1]], GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING);
    this.layer = tex("dust layer", [w, h], GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC);
    const buf = (label: string, data: Float32Array | Uint32Array | number, usage: number = GPUBufferUsage.STORAGE) => {
      const size = typeof data === "number" ? data : data.byteLength;
      const b = device.createBuffer({ label, size: Math.max(16, Math.ceil(size / 16) * 16), usage: usage | GPUBufferUsage.COPY_DST });
      if (typeof data !== "number") device.queue.writeBuffer(b, 0, data);
      return b;
    };
    this.made = made;
    const m = made.motes, n = m.n;
    const air = made.air;
    const motes = new Float32Array(n * MOTE_FLOATS);
    for (let i = 0; i < n; i++) {
      const o = i * MOTE_FLOATS;
      motes.set([...v3(m.P0, i * 3), at(m.size, i)], o);
      motes.set([...v3(m.N, i * 3), at(m.level, i)], o + 4);
      motes.set([...v3(m.axis, i * 3), at(m.spin, i)], o + 8);
      motes.set([at(m.alb, i), at(m.tilt, i), at(m.long, i), at(m.fall, i)], o + 12);
      motes.set([...v3(m.ph, i * 4), at(m.ph, i * 4 + 3)], o + 16);
      motes.set([at(m.bend, i * 2), at(m.bend, i * 2 + 1), at(m.oval, i), at(m.top, i)], o + 20);
      motes.set([at(m.fibre, i), at(m.flake, i), 0, 0], o + 24);
      for (let r = 0; r < 3; r++) {
        motes.set([...v3(m.freq, i * 9 + r * 3), 0], o + 28 + r * 4);
        motes.set([...v3(m.wph, i * 9 + r * 3), 0], o + 40 + r * 4);
      }
    }
    const eddies = new Float32Array(7 * 8);
    for (let e = 0; e < 7; e++) eddies.set([...v3(air.K, e * 3), at(air.W, e), ...v3(air.A, e * 3), at(air.Q, e)], e * 8);
    const hz = set.haze;
    const hazeAir = new Float32Array(12 * 8);
    for (let k = 0; k < 12; k++) hazeAir.set([...v3(hz.K, k * 3), at(hz.Q, k), at(hz.W, k), 0, 0, 0], k * 8);
    const sub = set.sub;
    this.count = n * sub * 9;
    this.instances = buf("dust instances", this.count * 64);
    const motesBuf = buf("dust motes", motes);
    const airBuf = buf("dust air", eddies);
    const profBuf = buf("dust knob", new Float32Array(set.shapes.profile_r));
    const depthBuf = buf("dust depth", depth);
    const jitBuf = buf("dust haze jitter", new Float32Array(hz.jitter));
    const hazeE = buf("dust haze light", hz.cells[0] * hz.cells[1] * hz.steps * 4);
    const hazeAirBuf = buf("dust haze air", hazeAir);
    this.uni = buf("dust", 17 * 16, GPUBufferUsage.UNIFORM);
    this.drawUni = buf("dust draw", 4 * 16, GPUBufferUsage.UNIFORM);

    const mod = device.createShaderModule({ label: "dust.wgsl", code: dustWgsl });
    const pipe = (entryPoint: string) => device.createComputePipeline({ label: `dust ${entryPoint}`, layout: "auto", compute: { module: mod, entryPoint } });
    this.motesAt = pipe("motes_at");
    this.hazeLight = pipe("haze_light");
    this.hazeAt = pipe("haze_at");
    const dmod = device.createShaderModule({ label: "dust_draw.wgsl", code: drawWgsl });
    this.blob = device.createRenderPipeline({
      label: "dust motes", layout: "auto",
      vertex: { module: dmod, entryPoint: "vs" },
      fragment: { module: dmod, entryPoint: "fs", targets: [{ format: "rgba16float", blend: { color: { srcFactor: "one", dstFactor: "one", operation: "add" }, alpha: { srcFactor: "one", dstFactor: "one", operation: "add" } } }] },
      primitive: { topology: "triangle-list" },
    });
    this.final = device.createComputePipeline({ label: "dust layer", layout: "auto", compute: { module: dmod, entryPoint: "layer" } });
    const bg = (p: GPUComputePipeline | GPURenderPipeline, entries: [number, GPUBindingResource][]) =>
      device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: entries.map(([binding, resource]) => ({ binding, resource })) });
    this.groups = {
      motes: bg(this.motesAt, [[0, { buffer: this.uni }], [1, { buffer: motesBuf }], [2, { buffer: airBuf }], [3, { buffer: profBuf }], [4, { buffer: this.instances }]]),
      hazeLight: bg(this.hazeLight, [[0, { buffer: this.uni }], [3, { buffer: profBuf }], [5, { buffer: depthBuf }], [6, { buffer: jitBuf }], [7, { buffer: hazeE }]]),
      hazeAt: bg(this.hazeAt, [[0, { buffer: this.uni }], [5, { buffer: depthBuf }], [6, { buffer: jitBuf }], [7, { buffer: hazeE }], [8, { buffer: hazeAirBuf }], [9, this.hazeTex.createView()]]),
      blob: bg(this.blob, [[0, { buffer: this.drawUni }], [1, { buffer: this.instances }], [2, { buffer: depthBuf }]]),
      final: bg(this.final, [[0, { buffer: this.drawUni }], [2, { buffer: depthBuf }], [3, this.motesTex.createView()], [4, this.hazeTex.createView()], [5, this.layer.createView()]]),
    };
    const c = set.camera, b = set.beam, l = set.look, s = set.shapes;
    const amp = (l.wander / Math.sqrt(3)) * 1.4;
    const fpx = (c.f / 36) * w;
    const u = new ArrayBuffer(17 * 16);
    const f = new Float32Array(u), ui = new Uint32Array(u);
    f.set([...c.eye, c.f, ...c.right, c.N, ...c.up, c.D, ...c.fwd, fpx], 0);
    f.set([...b.lamp, b.size, ...b.dir, b.d, ...b.across, b.half, ...b.along, b.soft], 16);
    f.set([b.E, b.fill, l.fill_light, l.level], 32);
    f.set([l.soft_help, l.glint, l.glint_width, amp], 36);
    f.set([...air.drift, l.pace / 30 / (2 * sub)], 40);
    f.set([s.knob[0], s.knob[1], s.casing[0], s.casing[1]], 44);
    f.set([s.casing[2], s.depth_knob, s.profile_r.length, 0], 48);
    ui.set([w, h, n, sub], 52);
    f.set([0, 0, hz.level, 0], 56);
    ui.set([hz.cells[0], hz.cells[1], hz.steps, Math.floor(w / hz.cells[0])], 60);
    f.set([hz.near, hz.far, hz.from_depth[0], hz.from_depth[1]], 64);
    this.uniform = u;
    device.queue.writeBuffer(this.uni, 0, u);
    const d = new ArrayBuffer(4 * 16);
    new Uint32Array(d).set([w, h, hz.cells[0], hz.cells[1]], 0);
    new Float32Array(d).set([...b.beam_color, l.amount, ...b.fill_color, hz.from_depth[0], hz.from_depth[1], 1, 1, 0], 4);
    device.queue.writeBuffer(this.drawUni, 0, d);
  }

  private readonly uniform: ArrayBuffer;

  encode(encoder: GPUCommandEncoder, frame: number, timings: DustTimings = {}): void {
    const f = new Float32Array(this.uniform);
    f[56] = frame;
    f[57] = (frame * this.set.look.pace) / 30;
    this.device.queue.writeBuffer(this.uni, 0, this.uniform);
    const hz = this.set.haze;
    {
      const pass = encoder.beginComputePass({ label: "dust motes", timestampWrites: timings.motes });
      if (!this.hazeReady) {
        pass.setPipeline(this.hazeLight);
        pass.setBindGroup(0, this.groups.hazeLight);
        pass.dispatchWorkgroups(Math.ceil((hz.cells[0] * hz.cells[1] * hz.steps) / 64));
        this.hazeReady = true;
      }
      pass.setPipeline(this.motesAt);
      pass.setBindGroup(0, this.groups.motes);
      pass.dispatchWorkgroups(Math.ceil((this.made.motes.n * this.set.sub) / 64));
      pass.setPipeline(this.hazeAt);
      pass.setBindGroup(0, this.groups.hazeAt);
      pass.dispatchWorkgroups(Math.ceil(hz.cells[0] / 8), Math.ceil(hz.cells[1] / 8));
      pass.end();
    }
    {
      const pass = encoder.beginRenderPass({ label: "dust draw", colorAttachments: [{ view: this.motesTex.createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] }], timestampWrites: timings.draw });
      pass.setPipeline(this.blob);
      pass.setBindGroup(0, this.groups.blob);
      pass.draw(6, this.count);
      pass.end();
    }
    {
      const pass = encoder.beginComputePass({ label: "dust layer", timestampWrites: timings.layer });
      pass.setPipeline(this.final);
      pass.setBindGroup(0, this.groups.final);
      pass.dispatchWorkgroups(Math.ceil(this.width / 8), Math.ceil(this.height / 8));
      pass.end();
    }
  }
}
