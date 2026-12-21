// The solver on the GPU: the air and the droplets stepped together, frame by frame, on one WebGPU device, and each frame written out
// as its leaves of 8³ voxels. Two frames of air are kept on the GPU for the droplets (they read the air between every second
// frame), so no air goes to disk.
//
// A run (run.ts) calls, per frame of air: `stepAir(fi)`; on every second frame `keepAir()`; then `stepDroplets(f)` for the frames
// those two kept frames cover; and `frame(f)` for the frames written. `checkpoint()` and `restore()` save and load everything a run
// needs to go on from where it stopped.
//
// The grid's storage is one interface (`Grid`): every kernel reads and writes the fields through the cell index, and the solver
// asks the grid for its buffers; the pressure's transform is the one part that needs the dense box (a sparse domain would solve it
// another way, multigrid over bricks).
import { CARRY, FFT, FORCES, HOLD, PACK, PROJECT, SNAPSHOT, SPIN, UNPACK } from "./air.wgsl.ts";
import { MARK, SPLAT, STEP } from "./droplets.wgsl.ts";
import { curls, TN } from "./noise.ts";
import { heightOf, poseAt, radices, type Setup, type Solid } from "./setup.ts";

const f = Math.fround;
const sstep = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max(f(f(x - a) / f(b - a)), 0), 1);
  return f(f(t * t) * f(3 - f(2 * t)));
};

/** The seconds of air in a frame of film, and a frame's start, in single precision. */
export const FILM_FRAME = f(1 / 30);
export const dtOf = (pace: number) => f(FILM_FRAME * pace);

/** The dense box: every field a buffer of cells, indexed k · nx · ny + j · nx + i. */
export interface Grid {
  nx: number;
  ny: number;
  nz: number;
  kz: number;
  cells: number;
  field(name: "v0" | "v1" | "v2" | "t" | "n0" | "n1" | "n2" | "nt" | "cm"): GPUBuffer;
  curl: GPUBuffer;
  /** The transform's two complex fields and their projections, `2 nz` layers each. */
  spectra: [GPUBuffer, GPUBuffer, GPUBuffer, GPUBuffer];
  /** The two frames kept for the droplets, a vec4 a cell. */
  kept: [GPUBuffer, GPUBuffer];
  swap(): void;
}

function denseGrid(device: GPUDevice, nx: number, ny: number, nz: number, kz: number): Grid {
  const cells = nx * ny * nz;
  const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
  const make = (label: string, bytes: number) => device.createBuffer({ label: `mist ${label}`, size: bytes, usage });
  const fields: Record<string, GPUBuffer> = {};
  for (const name of ["v0", "v1", "v2", "t", "n0", "n1", "n2", "nt", "cm"]) fields[name] = make(name, cells * 4);
  const spectra = [0, 1, 2, 3].map((k) => make(`spectrum ${k}`, cells * 2 * 8)) as Grid["spectra"];
  const kept = [make("kept 0", cells * 16), make("kept 1", cells * 16)] as Grid["kept"];
  return {
    nx,
    ny,
    nz,
    kz,
    cells,
    field: (name) => fields[name]!,
    curl: make("curl", cells * 16),
    spectra,
    kept,
    swap() {
      for (const [a, b] of [["v0", "n0"], ["v1", "n1"], ["v2", "n2"], ["t", "nt"]] as const) [fields[a], fields[b]] = [fields[b]!, fields[a]!];
    },
  };
}

/** A frame as written: its leaves (origins, 512 values each, z fastest) and the air's speed where the steam is. */
export interface FrameOut {
  frame: number;
  origins: Int32Array;
  values: Float32Array;
  /** The voxels' corner and size in the file's space (the box's own coordinates plus the setup's offset). */
  voxelCorner: [number, number, number];
  voxelSize: number;
  /** The air's speed (metres a second of film) at its cells under the steam's top, x fastest, with its grid. */
  air: { values: Float32Array; nx: number; ny: number; nz: number; corner: [number, number, number]; cell: number };
  live: number;
}

const workgroups = (threads: number, size = 64): [number, number] => {
  const groups = Math.ceil(threads / size);
  const x = Math.min(groups, 32768);
  return [x, Math.ceil(groups / x)];
};

export interface SolverOptions {
  /** Where the box's own coordinates go in the frames' files (added): the object's space has its pivot at the box's base centre. */
  fileOffset?: [number, number, number];
}

export class MistSolver {
  readonly device: GPUDevice;
  readonly setup: Setup;
  readonly grid: Grid;
  readonly dt: number;
  readonly fileOffset: [number, number, number];
  #airU: GPUBuffer;
  #dropU: GPUBuffer[];
  #frameU: GPUBuffer;
  #fftU = new Map<string, GPUBuffer>();
  #twiddles: GPUBuffer;
  #twAt = new Map<number, number>();
  #pipes: Record<string, GPUComputePipeline> = {};
  #emit: GPUBuffer;
  #solids: GPUBuffer;
  #aux: GPUBuffer;
  #fields: GPUBuffer;
  #fieldAt = new Map<Solid, number>();
  #emitMapAt: number[] = [];
  #pos: GPUBuffer[] = [];
  #meta: GPUBuffer[] = [];
  #perBatch: number;
  #flags: GPUBuffer;
  #flagsRead: GPUBuffer;
  #slots: GPUBuffer;
  #values: GPUBuffer | null = null;
  #valuesRead: GPUBuffer | null = null;
  #airOut: GPUBuffer;
  #airRead: GPUBuffer;
  #leaves: [number, number, number];
  #maxBinding: number;
  /** Which kept slot holds which frame of air. */
  keptFrames: [number | null, number | null] = [null, null];
  #nextKept = 0;
  #spotSum = 0;
  #vmax = 0;
  /** The last frame of air stepped, and of droplets. */
  airAt: number;
  dropsAt: number;

  constructor(device: GPUDevice, setup: Setup, options: SolverOptions = {}) {
    this.device = device;
    this.setup = setup;
    this.fileOffset = options.fileOffset ?? [0, 0, 0];
    const { kz, nz } = heightOf(setup.top, setup.dx);
    this.grid = denseGrid(device, setup.nx, setup.ny, nz, kz);
    this.dt = dtOf(setup.pace);
    this.airAt = setup.airFrom - 1;
    this.dropsAt = setup.dropFrom - 1;
    this.#maxBinding = device.limits.maxStorageBufferBindingSize;
    const U = GPUBufferUsage;
    this.#airU = device.createBuffer({ label: "mist air uniforms", size: 192, usage: U.UNIFORM | U.COPY_DST });
    this.#dropU = [0, 1, 2, 3].map((b) => device.createBuffer({ label: `mist droplet uniforms ${b}`, size: 256, usage: U.UNIFORM | U.COPY_DST }));
    this.#frameU = device.createBuffer({ label: "mist frame uniforms", size: 256, usage: U.UNIFORM | U.COPY_DST });

    // The transform's twiddles: each line length's table of exp(−2πi q / n), in double precision, rounded.
    const lengths = [...new Set([setup.nx, setup.ny, 2 * nz])];
    let at = 0;
    for (const n of lengths) {
      this.#twAt.set(n, at);
      at += n;
    }
    const tw = new Float32Array(at * 2);
    for (const n of lengths)
      for (let q = 0; q < n; q++) {
        const a = (-2 * Math.PI * q) / n;
        tw[(this.#twAt.get(n)! + q) * 2] = Math.cos(a);
        tw[(this.#twAt.get(n)! + q) * 2 + 1] = Math.sin(a);
      }
    this.#twiddles = device.createBuffer({ label: "mist twiddles", size: tw.byteLength, usage: U.STORAGE | U.COPY_DST });
    device.queue.writeBuffer(this.#twiddles, 0, tw);

    for (const [name, code] of Object.entries({ carry: CARRY, spin: SPIN, forces: FORCES, hold: HOLD, pack: PACK, project: PROJECT, unpack: UNPACK, snapshot: SNAPSHOT, fft: FFT, step: STEP, mark: MARK, splat: SPLAT, init: INIT, airOut: AIR_OUT }))
      this.#pipes[name] = device.createComputePipeline({ label: `mist ${name}`, layout: "auto", compute: { module: device.createShaderModule({ label: `mist ${name}`, code }), entryPoint: "main" } });

    // The emitters, the solids' fields and the emitters' maps, the solids (per frame), the curl tile.
    const emitters = setup.emitters;
    let fieldLen = 0;
    for (const s of setup.solids)
      if (s.shape.kind === "field") {
        this.#fieldAt.set(s, fieldLen);
        fieldLen += s.shape.field.depth.length;
      }
    for (const e of emitters) {
      this.#emitMapAt.push(fieldLen);
      if (e.map) fieldLen += e.map.size * e.map.size;
    }
    this.#fields = device.createBuffer({ label: "mist fields", size: Math.max(16, fieldLen * 4), usage: U.STORAGE | U.COPY_DST });
    for (const s of setup.solids) if (s.shape.kind === "field") device.queue.writeBuffer(this.#fields, this.#fieldAt.get(s)! * 4, s.shape.field.depth);
    const ed = new ArrayBuffer(Math.max(1, emitters.length) * 64);
    const ef = new Float32Array(ed);
    const eu = new Uint32Array(ed);
    let sum = 0;
    let vmax = 0;
    emitters.forEach((e, i) => {
      const area = f(f(f(e.hx) * f(e.hy)) * f(e.steam));
      sum = f(sum + area);
      const most = e.map ? mapMax(e.map) : 1;
      vmax = Math.max(vmax, f(f(e.steam) * f(Math.max(most, 1e-6))));
      const yaw = (e.yaw * Math.PI) / 180;
      ef.set([e.x, e.y, e.hx, e.hy, e.steam, e.warmth, area, e.variation, e.z, Math.cos(yaw), Math.sin(yaw), Math.floor(f(f(e.z - setup.corner[2]) / setup.dx) + 1e-6)], i * 16);
      eu.set([this.#emitMapAt[i]!, e.map?.size ?? 0, e.map ? 1 : 0, 0], i * 16 + 12);
    });
    this.#spotSum = sum;
    this.#vmax = f(vmax * f(1.8));
    this.#emit = device.createBuffer({ label: "mist emitters", size: ed.byteLength, usage: U.STORAGE | U.COPY_DST });
    device.queue.writeBuffer(this.#emit, 0, ed);
    this.#solids = device.createBuffer({ label: "mist solids", size: Math.max(1, setup.solids.length) * 176, usage: U.STORAGE | U.COPY_DST });
    this.#aux = device.createBuffer({ label: "mist aux", size: (TN * TN * TN + Math.max(1, setup.solids.length) * 11) * 16, usage: U.STORAGE | U.COPY_DST });
    device.queue.writeBuffer(this.#aux, 0, curls(setup.seed));
    this.writeEmitterMaps(setup.dropFrom);

    // The droplets: four batches.
    this.#perBatch = Math.ceil(setup.droplets.count / 4);
    for (let b = 0; b < 4; b++) {
      this.#pos.push(device.createBuffer({ label: `mist droplets ${b}`, size: this.#perBatch * 16, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST }));
      this.#meta.push(device.createBuffer({ label: `mist droplet state ${b}`, size: this.#perBatch * 8, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST }));
    }

    // The frames' leaves.
    const v = setup.voxel;
    const span = (n: number, c: number) => Math.ceil((n * setup.dx - c) / v.size / 8);
    this.#leaves = [span(setup.nx, v.corner[0]), span(setup.ny, v.corner[1]), Math.ceil((setup.top - v.corner[2]) / v.size / 8)];
    const leafCount = this.#leaves[0] * this.#leaves[1] * this.#leaves[2];
    this.#flags = device.createBuffer({ label: "mist leaf flags", size: leafCount * 4, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST });
    this.#flagsRead = device.createBuffer({ label: "mist leaf flags read", size: leafCount * 4, usage: U.MAP_READ | U.COPY_DST });
    this.#slots = device.createBuffer({ label: "mist leaf slots", size: leafCount * 4, usage: U.STORAGE | U.COPY_DST });
    const airCells = setup.nx * setup.ny * this.grid.kz;
    this.#airOut = device.createBuffer({ label: "mist air out", size: airCells * 16, usage: U.STORAGE | U.COPY_SRC });
    this.#airRead = device.createBuffer({ label: "mist air read", size: airCells * 16, usage: U.MAP_READ | U.COPY_DST });
  }

  /** Droplets that start the run: none alive, each with its own chance (a seed a batch). */
  startDroplets(): void {
    const enc = this.device.createCommandEncoder();
    for (let b = 0; b < 4; b++) {
      this.#writeDropU(b, this.setup.dropFrom, 0);
      const pass = enc.beginComputePass();
      pass.setPipeline(this.#pipes.init!);
      pass.setBindGroup(0, this.#bind("init", [this.#dropU[b]!, this.#pos[b]!, this.#meta[b]!]));
      pass.dispatchWorkgroups(256, Math.ceil(this.#perBatch / 65536));
      pass.end();
    }
    this.device.queue.submit([enc.finish()]);
  }

  /** The air, its warmth and its spin all still, at the start of a run. */
  startAir(): void {
    const enc = this.device.createCommandEncoder();
    for (const name of ["v0", "v1", "v2", "t"] as const) enc.clearBuffer(this.grid.field(name));
    this.device.queue.submit([enc.finish()]);
    this.airAt = this.setup.airFrom - 1;
    this.dropsAt = this.setup.dropFrom - 1;
    this.keptFrames = [null, null];
    this.#nextKept = 0;
  }

  #bind(pipe: string, buffers: GPUBuffer[]): GPUBindGroup {
    return this.device.createBindGroup({ layout: this.#pipes[pipe]!.getBindGroupLayout(0), entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) });
  }

  #airUniforms(fi: number): ArrayBuffer {
    const s = this.setup;
    const g = this.grid;
    const b = new ArrayBuffer(192);
    const u = new Uint32Array(b);
    const i = new Int32Array(b);
    const x = new Float32Array(b);
    u.set([g.nx, g.ny, g.nz, g.nx * g.ny], 0);
    x[4] = s.dx;
    x[5] = this.dt;
    x[6] = f(fi * this.dt);
    i[7] = s.seed;
    const lid = f(g.nz * f(s.dx));
    // the stilling under the lid starts 0.33 m below it (in double precision: a 1.28 m lid gives 0.95)
    const sponge = g.nz * s.dx - 0.33;
    const yaw = (s.yaw * Math.PI) / 180;
    x.set([s.corner[0], s.corner[1], s.corner[2], lid], 8);
    x.set([Math.cos(yaw), Math.sin(yaw), sponge, 0], 12);
    x.set(s.dampX, 16);
    x.set(s.dampY, 20);
    x.set([s.buoyancy, s.swirl, s.surfaceDrag, s.gust], 24);
    x.set([s.stir, s.stirSize, f(Math.exp(f(f(-this.dt) * f(s.cooling)))), s.smooth], 28);
    x.set([s.wind[0], s.wind[1], s.grain, s.warmGrain], 32);
    const levels = s.emitters.map((e) => Math.floor(f(f(e.z - s.corner[2]) / s.dx) + 1e-6));
    u.set([s.emitters.length, s.solids.length, levels.length ? Math.min(...levels) : 1, levels.length ? Math.max(...levels) + 1 : 0], 36);
    // the one who walks: where at this frame, how fast to the next, how solid by now
    const w = s.walker;
    if (w && w.rows.length && w.strength > 0) {
      const ft = f(fi * FILM_FRAME);
      const w0 = rowsAt(w.rows, ft);
      const w1 = rowsAt(w.rows, f(ft + FILM_FRAME));
      const here = f(f(w.strength) * sstep(0, 0.4, f(ft - w.rows[0]![0])));
      const vx = f(f(w1[0]! - w0[0]!) / this.dt);
      const vy = f(f(w1[1]! - w0[1]!) / this.dt);
      const c = Math.cos(yaw);
      const sn = Math.sin(yaw);
      x.set([w0[0]!, w0[1]!, here, w.radius], 40);
      x.set([c * vx + sn * vy, -sn * vx + c * vy, 0, 0], 44);
    }
    return b;
  }

  /** The solids at a frame, as the kernels read them (11 vec4s each). */
  #solidData(fi: number): ArrayBuffer {
    const s = this.setup;
    const b = new ArrayBuffer(Math.max(1, s.solids.length) * 176);
    const x = new Float32Array(b);
    const u = new Uint32Array(b);
    const margin = 2 * s.dx;
    s.solids.forEach((solid, n) => {
      const p = poseAt(solid, fi, s.airFrom);
      const o = n * 44;
      const [a0, a1, a2] = p.axes;
      const field = solid.shape.kind === "field" ? solid.shape.field : null;
      x.set([...a0, field ? 1 : 0], o);
      x.set([...a1, solid.moving ? 1 : 0], o + 4);
      x.set([...a2, solid.stopsDroplets ? 1 : 0], o + 8);
      x.set([...p.centre, solid.blocksBirth ? 1 : 0], o + 12);
      x.set(field ? [...field.corner, field.cell] : [...(solid.shape as { half: [number, number, number] }).half, 0], o + 16);
      x.set([...p.spin, 0], o + 20);
      x.set([...p.pivot, 0], o + 24);
      x.set([...p.slide, 0], o + 28);
      // its bounds in the world, a margin past them (the holds reach 0.8 of a cell out)
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      const box: [number[], number[]] = field ? [field.corner, field.corner.map((c, k) => c + field.size[k]! * field.cell)] : [(solid.shape as { half: number[] }).half.map((h) => -h), (solid.shape as { half: number[] }).half];
      for (let c = 0; c < 8; c++) {
        const q = [c & 1 ? box[1][0]! : box[0][0]!, c & 2 ? box[1][1]! : box[0][1]!, c & 4 ? box[1][2]! : box[0][2]!];
        for (let k = 0; k < 3; k++) {
          const w = p.centre[k]! + a0[k]! * q[0]! + a1[k]! * q[1]! + a2[k]! * q[2]!;
          lo[k] = Math.min(lo[k]!, w);
          hi[k] = Math.max(hi[k]!, w);
        }
      }
      x.set([lo[0]! - margin, lo[1]! - margin, lo[2]! - margin, 0], o + 32);
      x.set([hi[0]! + margin, hi[1]! + margin, hi[2]! + margin, 0], o + 36);
      if (field) u.set([this.#fieldAt.get(solid)!, field.size[0], field.size[1], field.size[2]], o + 40);
    });
    return b;
  }

  /** Emitters' maps at a frame (those that change with time). */
  writeEmitterMaps(fi: number): void {
    this.setup.emitters.forEach((e, i) => {
      if (!e.map) return;
      const values = e.map.frames instanceof Float32Array ? e.map.frames : (e.map.frames.get(fi) ?? [...e.map.frames.values()][0]);
      if (values) this.device.queue.writeBuffer(this.#fields, this.#emitMapAt[i]! * 4, values);
    });
  }

  /** One frame of air: carried, spun, pushed, held by the solids and the walker, its pressure taken out twice. */
  stepAir(fi: number): void {
    const d = this.device;
    const g = this.grid;
    d.queue.writeBuffer(this.#airU, 0, this.#airUniforms(fi));
    d.queue.writeBuffer(this.#solids, 0, this.#solidData(fi));
    const enc = d.createCommandEncoder({ label: `mist air ${fi}` });
    const run = (pipe: string, buffers: GPUBuffer[], threads: number) => {
      const pass = enc.beginComputePass();
      pass.setPipeline(this.#pipes[pipe]!);
      pass.setBindGroup(0, this.#bind(pipe, [this.#airU, ...buffers]));
      pass.dispatchWorkgroups(...workgroups(threads));
      pass.end();
    };
    const F = (n: Parameters<Grid["field"]>[0]) => g.field(n);
    run("carry", [F("v0"), F("v1"), F("v2"), F("t"), F("n0"), F("n1"), F("n2"), F("nt")], g.cells);
    g.swap();
    run("spin", [F("v0"), F("v1"), F("v2"), g.curl, F("cm")], g.cells);
    run("forces", [F("v0"), F("v1"), F("v2"), F("t"), g.curl, F("cm"), this.#emit], g.cells);
    for (let pass = 0; pass < 2; pass++) {
      run("hold", [F("v0"), F("v1"), F("v2"), this.#solids, this.#fields], g.cells);
      this.#press(enc, run);
    }
    d.queue.submit([enc.finish()]);
    this.airAt = fi;
  }

  #press(enc: GPUCommandEncoder, run: (pipe: string, buffers: GPUBuffer[], threads: number) => void): void {
    const g = this.grid;
    const [a, b, oa, ob] = g.spectra;
    const nm = 2 * g.nz;
    run("pack", [g.field("v0"), g.field("v1"), g.field("v2"), a, b], nm * g.nx * g.ny);
    for (const buf of [a, b]) for (const axis of ["x", "y", "z"] as const) this.#fft(enc, buf, axis, -1);
    run("project", [a, b, oa, ob], nm * g.nx * g.ny);
    for (const buf of [oa, ob]) for (const axis of ["z", "x", "y"] as const) this.#fft(enc, buf, axis, 1);
    run("unpack", [g.field("v0"), g.field("v1"), g.field("v2"), oa, ob], g.cells);
  }

  #fft(enc: GPUCommandEncoder, buffer: GPUBuffer, axis: "x" | "y" | "z", sign: number): void {
    const g = this.grid;
    const nm = 2 * g.nz;
    const pl = g.nx * g.ny;
    const key = `${axis}${sign}`;
    let ub = this.#fftU.get(key);
    const n = axis === "x" ? g.nx : axis === "y" ? g.ny : nm;
    const lines = axis === "z" ? pl : axis === "x" ? g.ny * nm : g.nx * nm;
    if (!ub) {
      const b = new ArrayBuffer(96);
      const u = new Uint32Array(b);
      const x = new Float32Array(b);
      const rad = radices(n);
      // lines: x along rows (c1 rows a plane), y along columns, z through the planes
      const [stride, c1, s1, s2] = axis === "x" ? [1, g.ny, g.nx, pl] : axis === "y" ? [g.nx, g.nx, 1, pl] : [pl, pl, 1, 0];
      u.set([n, stride, c1, s1, s2, lines, rad.length, this.#twAt.get(n)!], 0);
      x[8] = sign;
      u.set(rad, 12);
      ub = this.device.createBuffer({ label: `mist fft ${key}`, size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(ub, 0, b);
      this.#fftU.set(key, ub);
    }
    const pass = enc.beginComputePass();
    pass.setPipeline(this.#pipes.fft!);
    pass.setBindGroup(0, this.#bind("fft", [ub, buffer, this.#twiddles]));
    const x = Math.min(lines, 32768);
    pass.dispatchWorkgroups(x, Math.ceil(lines / x));
    pass.end();
  }

  /** Keeps the air as it is now (after an even frame of air) for the droplets. */
  keepAir(): void {
    const slot = this.#nextKept;
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(this.#pipes.snapshot!);
    const g = this.grid;
    pass.setBindGroup(0, this.#bind("snapshot", [this.#airU, g.field("v0"), g.field("v1"), g.field("v2"), g.field("t"), g.kept[slot]!]));
    pass.dispatchWorkgroups(...workgroups(g.cells));
    pass.end();
    this.device.queue.submit([enc.finish()]);
    this.keptFrames[slot] = this.airAt;
    this.#nextKept = 1 - slot;
  }

  #writeDropU(batch: number, fi: number, mixAir: number, buffer = this.#dropU[batch]!): void {
    const s = this.setup;
    const g = this.grid;
    const d = s.droplets;
    const b = new ArrayBuffer(256);
    const u = new Uint32Array(b);
    const i = new Int32Array(b);
    const x = new Float32Array(b);
    const bSeed = (Math.imul(batch, 0x9e3779b9) + 0x1337cafe) >>> 0;
    u[0] = this.#perBatch;
    i[1] = fi;
    i[2] = s.seed;
    u[3] = s.emitters.length;
    const sq = f(Math.sqrt(this.dt));
    x.set([this.dt, f(fi * this.dt), mixAir, d.fine, d.fineSize, d.life, d.dry, d.warm, f(d.spread * sq), f(d.spreadSoft * sq), d.softShare, d.leave, d.low, this.#vmax, this.#spotSum], 4);
    u[19] = s.solids.length;
    x[20] = s.grain;
    x[21] = s.warmGrain;
    u[22] = bSeed;
    // where droplets go, 2 cm under the steam's top, and where they start to fade, 16 cm under that (in double precision)
    const ceiling = g.kz * s.dx - s.dx;
    x[23] = ceiling;
    x[24] = ceiling - 0.16;
    x[25] = s.dx;
    u.set([g.nx, g.ny, g.nz, g.nx * g.ny, 0, TN * TN * TN], 26);
    const yaw = (s.yaw * Math.PI) / 180;
    x.set([...s.corner, 0], 32);
    x.set([Math.cos(yaw), Math.sin(yaw), 0, 0], 36);
    x.set(s.steam.kill, 40);
    x.set(s.steam.fadeX, 44);
    x.set(s.steam.fadeY, 48);
    x.set([...s.voxel.corner, s.voxel.size], 52);
    u.set([...this.#leaves, 0], 56);
    x.set([s.voxel.unit / s.voxel.size ** 3, 0, 0, 0], 60);
    this.device.queue.writeBuffer(buffer, 0, b);
  }

  /** One frame of droplets (all four batches), on the air between the two frames kept (the earlier one at `a`). */
  stepDroplets(fi: number): void {
    const first = this.setup.airFrom;
    const iAir = (fi - first) & ~1;
    const a = this.keptFrames.indexOf(first + iAir);
    const b = this.keptFrames.indexOf(first + iAir + 2);
    if (a < 0 || b < 0) throw new Error(`frame ${fi}'s droplets need the air at frames ${first + iAir} and ${first + iAir + 2}, kept: ${this.keptFrames.join(", ")}`);
    const mix = (fi - first - iAir) * 0.5;
    this.device.queue.writeBuffer(this.#aux, TN * TN * TN * 16, this.#solidData(fi));
    const enc = this.device.createCommandEncoder({ label: `mist droplets ${fi}` });
    for (let batch = 0; batch < 4; batch++) {
      this.#writeDropU(batch, fi, mix);
      const pass = enc.beginComputePass();
      pass.setPipeline(this.#pipes.step!);
      pass.setBindGroup(0, this.#bind("step", [this.#dropU[batch]!, this.#pos[batch]!, this.#meta[batch]!, this.grid.kept[a]!, this.grid.kept[b]!, this.#emit, this.#aux, this.#fields]));
      pass.dispatchWorkgroups(256, Math.ceil(this.#perBatch / 65536));
      pass.end();
    }
    this.device.queue.submit([enc.finish()]);
    this.dropsAt = fi;
  }

  /** The frame the droplets are at, as leaves: which leaves they reach, then their shares added into those, and the air's speed. */
  async frame(fi: number): Promise<FrameOut> {
    const d = this.device;
    const leafCount = this.#leaves[0] * this.#leaves[1] * this.#leaves[2];
    this.#writeDropU(0, fi, 0, this.#frameU);
    let enc = d.createCommandEncoder();
    enc.clearBuffer(this.#flags);
    for (let batch = 0; batch < 4; batch++) {
      const pass = enc.beginComputePass();
      pass.setPipeline(this.#pipes.mark!);
      pass.setBindGroup(0, this.#bind("mark", [this.#frameU, this.#pos[batch]!, this.#flags]));
      pass.dispatchWorkgroups(256, Math.ceil(this.#perBatch / 65536));
      pass.end();
    }
    enc.copyBufferToBuffer(this.#flags, 0, this.#flagsRead, 0, leafCount * 4);
    d.queue.submit([enc.finish()]);
    await this.#flagsRead.mapAsync(GPUMapMode.READ);
    const flags = new Uint32Array(this.#flagsRead.getMappedRange().slice(0));
    this.#flagsRead.unmap();
    // the leaves in the writer's order: z, then y, then x
    const slots = new Int32Array(leafCount).fill(-1);
    const origins: number[] = [];
    let n = 0;
    const [bx, by] = this.#leaves;
    for (let l = 0; l < leafCount; l++)
      if (flags[l]) {
        slots[l] = n++;
        origins.push((l % bx) * 8, (Math.floor(l / bx) % by) * 8, Math.floor(l / (bx * by)) * 8);
      }
    d.queue.writeBuffer(this.#slots, 0, slots);
    // the values, in chunks a binding can hold
    const perChunk = Math.max(1, Math.floor(Math.min(this.#maxBinding, 1 << 30) / 2048));
    const values = new Float32Array(n * 512);
    for (let lo = 0; lo < n; lo += perChunk) {
      const hi = Math.min(n, lo + perChunk);
      const bytes = (hi - lo) * 2048;
      if (!this.#values || this.#values.size < bytes) {
        this.#values?.destroy();
        this.#valuesRead?.destroy();
        const size = Math.ceil((bytes * 1.25) / 2048) * 2048;
        this.#values = d.createBuffer({ label: "mist leaf values", size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
        this.#valuesRead = d.createBuffer({ label: "mist leaf values read", size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      }
      const ub = new ArrayBuffer(16);
      new Float32Array(ub).set([this.setup.voxel.unit / this.setup.voxel.size ** 3, lo, hi, 0]);
      d.queue.writeBuffer(this.#frameU, 240, ub);
      enc = d.createCommandEncoder();
      enc.clearBuffer(this.#values, 0, bytes);
      for (let batch = 0; batch < 4; batch++) {
        const pass = enc.beginComputePass();
        pass.setPipeline(this.#pipes.splat!);
        pass.setBindGroup(0, this.#bind("splat", [this.#frameU, this.#pos[batch]!, this.#slots, this.#values]));
        pass.dispatchWorkgroups(256, Math.ceil(this.#perBatch / 65536));
        pass.end();
      }
      enc.copyBufferToBuffer(this.#values, 0, this.#valuesRead!, 0, bytes);
      d.queue.submit([enc.finish()]);
      await this.#valuesRead!.mapAsync(GPUMapMode.READ, 0, bytes);
      values.set(new Float32Array(this.#valuesRead!.getMappedRange(0, bytes)), lo * 512);
      this.#valuesRead!.unmap();
    }
    // the air's speed the droplets rode, under the steam's top
    const air = await this.airAt_(fi);
    const v = this.setup.voxel;
    return {
      frame: fi,
      origins: Int32Array.from(origins),
      values,
      voxelCorner: [v.corner[0] + this.fileOffset[0], v.corner[1] + this.fileOffset[1], v.corner[2] + this.fileOffset[2]],
      voxelSize: v.size,
      air: { values: air, nx: this.grid.nx, ny: this.grid.ny, nz: this.grid.kz, corner: [...this.fileOffset], cell: this.setup.dx },
      live: n,
    };
  }

  /** The air between the two kept frames at a droplets' frame, under the steam's top: x, y, z speeds (a second of film) and warmth. */
  async airAt_(fi: number): Promise<Float32Array> {
    const first = this.setup.airFrom;
    const iAir = (fi - first) & ~1;
    const a = this.keptFrames.indexOf(first + iAir);
    const b = this.keptFrames.indexOf(first + iAir + 2);
    const cells = this.setup.nx * this.setup.ny * this.grid.kz;
    const ub = new ArrayBuffer(16);
    new Float32Array(ub).set([(fi - first - iAir) * 0.5, this.setup.pace, 0, 0]);
    new Uint32Array(ub)[2] = cells;
    const u = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(u, 0, ub);
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(this.#pipes.airOut!);
    pass.setBindGroup(0, this.#bind("airOut", [u, this.grid.kept[Math.max(a, 0)]!, this.grid.kept[Math.max(b, 0)]!, this.#airOut]));
    pass.dispatchWorkgroups(...workgroups(cells));
    pass.end();
    enc.copyBufferToBuffer(this.#airOut, 0, this.#airRead, 0, cells * 16);
    this.device.queue.submit([enc.finish()]);
    await this.#airRead.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(this.#airRead.getMappedRange().slice(0));
    this.#airRead.unmap();
    u.destroy();
    return out;
  }

  /** A kept frame of air, read back (for the checks): a vec4 a cell over the whole grid. */
  async readKept(slot: 0 | 1): Promise<Float32Array> {
    return this.#read(this.grid.kept[slot]!, this.grid.cells * 16);
  }

  async #read(buffer: GPUBuffer, bytes: number, offset = 0): Promise<Float32Array> {
    const read = this.device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(buffer, offset, read, 0, bytes);
    this.device.queue.submit([enc.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(read.getMappedRange().slice(0));
    read.unmap();
    read.destroy();
    return out;
  }

  /** Everything a run needs to go on: the air now, the two kept frames, the droplets, and where each stands. */
  async checkpoint(): Promise<{ state: { airAt: number; dropsAt: number; keptFrames: [number | null, number | null]; nextKept: number }; parts: [string, Uint8Array][] }> {
    const g = this.grid;
    const parts: [string, Uint8Array][] = [];
    for (const name of ["v0", "v1", "v2", "t"] as const) parts.push([`air-${name}.bin`, new Uint8Array((await this.#read(g.field(name), g.cells * 4)).buffer)]);
    for (const k of [0, 1] as const) parts.push([`kept-${k}.bin`, new Uint8Array((await this.#read(g.kept[k], g.cells * 16)).buffer)]);
    for (let b = 0; b < 4; b++) {
      parts.push([`drops-${b}.bin`, new Uint8Array((await this.#read(this.#pos[b]!, this.#perBatch * 16)).buffer)]);
      parts.push([`drop-state-${b}.bin`, new Uint8Array((await this.#read(this.#meta[b]!, this.#perBatch * 8)).buffer)]);
    }
    return { state: { airAt: this.airAt, dropsAt: this.dropsAt, keptFrames: [...this.keptFrames], nextKept: this.#nextKept }, parts };
  }

  /** Goes on from a checkpoint. */
  restore(state: { airAt: number; dropsAt: number; keptFrames: [number | null, number | null]; nextKept: number }, part: (name: string) => Uint8Array): void {
    const g = this.grid;
    const q = this.device.queue;
    for (const name of ["v0", "v1", "v2", "t"] as const) q.writeBuffer(g.field(name), 0, part(`air-${name}.bin`));
    for (const k of [0, 1] as const) q.writeBuffer(g.kept[k], 0, part(`kept-${k}.bin`));
    for (let b = 0; b < 4; b++) {
      q.writeBuffer(this.#pos[b]!, 0, part(`drops-${b}.bin`));
      q.writeBuffer(this.#meta[b]!, 0, part(`drop-state-${b}.bin`));
    }
    this.airAt = state.airAt;
    this.dropsAt = state.dropsAt;
    this.keptFrames = [...state.keptFrames];
    this.#nextKept = state.nextKept;
  }

  /** The GPU memory the solver holds, bytes. */
  get bytes(): number {
    const g = this.grid;
    const air = g.cells * 4 * 9 + g.cells * 16 + g.cells * 16 * 4 + g.cells * 16 * 2;
    return air + this.#perBatch * 24 * 4 + (this.#values?.size ?? 0) * 2 + this.#flags.size * 3 + this.#airOut.size * 2 + this.#aux.size + this.#fields.size;
  }

  destroy(): void {
    for (const name of ["v0", "v1", "v2", "t", "n0", "n1", "n2", "nt", "cm"] as const) this.grid.field(name).destroy();
    for (const b of [...this.grid.spectra, ...this.grid.kept, this.grid.curl, ...this.#pos, ...this.#meta, this.#flags, this.#flagsRead, this.#slots, this.#airOut, this.#airRead, this.#aux, this.#fields, this.#emit, this.#solids, this.#twiddles]) b.destroy();
    this.#values?.destroy();
    this.#valuesRead?.destroy();
  }
}

/** Rows [t, x, y] at t, linear between, single precision. */
function rowsAt(r: number[][], t: number): number[] {
  if (t <= r[0]![0]!) return r[0]!.slice(1);
  if (t >= r[r.length - 1]![0]!) return r[r.length - 1]!.slice(1);
  const i = r.findIndex((q) => q[0]! > t);
  const a = r[i - 1]!;
  const b = r[i]!;
  const k = f(f(t - a[0]!) / f(b[0]! - a[0]!));
  return a.slice(1).map((v, j) => f(v + f(f(b[j + 1]! - v) * k)));
}

function mapMax(map: NonNullable<Setup["emitters"][number]["map"]>): number {
  let most = 0;
  const all = map.frames instanceof Float32Array ? [map.frames] : [...map.frames.values()];
  for (const values of all) for (const v of values) most = Math.max(most, v);
  return most;
}

/** The droplets at the start: none alive, each with its own chance. */
const INIT = /* wgsl */ `
struct D { w: array<vec4<u32>, 16> } // the droplets' uniforms (droplets.wgsl.ts D): n is word 0, the batch's seed word 22
@group(0) @binding(0) var<uniform> P: D;
@group(0) @binding(1) var<storage, read_write> drops_pos: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> drops_meta: array<vec2<u32>>;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x + gid.y * 65536u;
  if (i >= P.w[0].x) { return; }
  var h = (i * 0x85ebca6bu) ^ P.w[5].z;
  h ^= h >> 13u;
  h *= 0xc2b2ae35u;
  h ^= h >> 16u;
  drops_pos[i] = vec4<f32>(0.0, 0.0, 0.0, 2.0);
  drops_meta[i] = vec2<u32>(bitcast<u32>(1.0), h | 1u);
}
`;

/** The air the droplets rode at a frame, under the steam's top: speeds as a second of film (times the pace), and warmth. */
const AIR_OUT = /* wgsl */ `
struct U { mixAir: f32, pace: f32, cells: u32, _a: u32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> a: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> b: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> out: array<vec4<f32>>;
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) l: u32, @builtin(num_workgroups) n: vec3<u32>) {
  let o = (w.y * n.x + w.x) * 64u + l;
  if (o >= u.cells) { return; }
  let v = mix(a[o], b[o], u.mixAir);
  out[o] = vec4<f32>(v.xyz * u.pace, v.w);
}
`;
