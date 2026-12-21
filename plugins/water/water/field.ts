// The steps' waves anywhere a walker goes, without an edge: two grids that move with the walker and share each step's waves
// between them, a fine one holding the short waves and a wide one the long. A grid is periodic (its transform rings the far
// side with whatever crosses an edge), so a step is cooked in a grid only while every wave of it still alive can't yet have
// reached that grid's edge: its weight there falls smoothly to zero before that, and a ring is never cut or seen twice.
//
// Exact as the film's water is, for what each grid holds: the same steps, pads, spectrum and transforms (gpu.ts), only cooked
// in a frame that moves (`origin`, `rotation`) and each grid keeping its share of wavenumbers (`keep`). What is left out, and why:
// - waves longer than `longest` (3 m): a footstep's slopes there are below a thousandth of its shortest waves';
// - a step's short waves once the walker has left it behind (its weight in the fine grid falls), its long waves staying.
//
// Plain TypeScript and WebGPU; a renderer reads the grids' textures and frames (`frames`) to sample them.
import { type StepsFrame, WaterGpu, type WaterTextureTargets } from "./gpu.ts";
import type { Step, WaterParams } from "./params.ts";
import { G, NU, omega, SIGMA_RHO, Water } from "./water.ts";

/** A grid's size: cells along its rows and columns, and a cell's size in metres. */
export interface FieldGridSpec {
  cells: [number, number];
  cell: number;
  /** Metres at its edges over which a reader fades it out (it should hold nothing there). */
  fade: number;
}

export interface WaterFieldOptions {
  fine: FieldGridSpec;
  wide: FieldGridSpec;
  /** Wavelengths (metres) between which the waves pass from the fine grid to the wide one, shortest first. */
  split: [number, number];
  /** The longest waves kept, metres. */
  longest: number;
  /** Seconds before `forget` over which a step fades out, so no ring ends at once. */
  fadeOut: number;
  /** One transform scratch for both grids (they never cook at once): a grid's worth of memory less. Default false. */
  shareScratch?: boolean;
}

/** Where a grid lies in the water's space: its first cell, and its turn about Z (radians). */
export interface GridFrame {
  origin: [number, number];
  rotation: number;
}

export interface FieldGrid {
  readonly name: "fine" | "wide";
  readonly water: Water;
  readonly gpu: WaterGpu;
  readonly spec: FieldGridSpec;
  readonly size: [number, number];
  /** Metres a step's still-living waves can have spread by each tenth of a second of its age. */
  readonly reach: Float32Array;
  /** The slowest group speed among the wavenumbers it keeps, metres a second. */
  readonly slowest: number;
  frame: GridFrame;
  weights: Float32Array;
}

const smooth = (a: number, b: number, x: number) => {
  const q = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return q * q * (3 - 2 * q);
};

/** Group speed dω/dk of the film's waves (gravity, surface tension, depth), metres a second. */
function groupSpeed(k: number, depth: number): number {
  const h = 1e-3 * k;
  return (omega(k + h, depth) - omega(k - h, depth)) / (2 * h);
}

export class WaterField {
  readonly p: WaterParams;
  readonly grids: [FieldGrid, FieldGrid];
  readonly options: WaterFieldOptions;
  steps: Step[] = [];
  #scratch: GPUBuffer | null;

  /** `tiles`: the Water whose idle water and breath tiles the grids share (made once; its tiles take most of a second). */
  constructor(device: GPUDevice, tiles: Water, options: WaterFieldOptions) {
    this.p = tiles.p;
    this.options = options;
    const [lo, hi] = options.split.map((l) => (2 * Math.PI) / l) as [number, number];
    const kLong = (2 * Math.PI) / options.longest;
    // In log k a smooth step: 0 at the longer split wavelength, 1 at the shorter; the fine grid keeps it, the wide the rest.
    const share = (k: number) => smooth(Math.log(hi), Math.log(lo), Math.log(k));
    const long = (k: number) => smooth(Math.log(kLong * 0.7), Math.log(kLong), Math.log(k));
    const keepFine = share;
    const keepWide = (k: number) => (1 - share(k)) * long(k);
    const cells = Math.max(options.fine.cells[0] * options.fine.cells[1], options.wide.cells[0] * options.wide.cells[1]);
    this.#scratch = options.shareScratch ? device.createBuffer({ label: "water field scratch", size: cells * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC }) : null;
    const make = (name: "fine" | "wide", spec: FieldGridSpec, keep: (k: number) => number): FieldGrid => {
      const p = structuredClone(tiles.p);
      p.cell = spec.cell;
      p.domain = [0, spec.cells[0] * spec.cell, 0, spec.cells[1] * spec.cell];
      const water = new Water([], p, { ambient: tiles.ambient, breath: tiles.breath });
      const gpu = new WaterGpu(device, water, { tiles: false, keep, ...(this.#scratch && { scratch: this.#scratch }) });
      return { name, water, gpu, spec, size: [spec.cells[0] * spec.cell, spec.cells[1] * spec.cell], reach: this.#reach(spec, keep), slowest: this.#slowest(spec, keep), frame: { origin: [0, 0], rotation: 0 }, weights: new Float32Array(0) };
    };
    this.grids = [make("fine", options.fine, keepFine), make("wide", options.wide, keepWide)];
  }

  /**
   * How far a step's waves that are still alive can have gone, by age: the fastest group speed among the wavenumbers the grid
   * keeps whose friction hasn't yet taken them below 2 % (exp(−2νk²τ)), times the age, plus the pads' own size. Tabulated
   * every 0.1 s to `forget`.
   */
  #reach(spec: FieldGridSpec, keep: (k: number) => number): Float32Array {
    const p = this.p;
    const kMax = Math.PI / spec.cell;
    const kMin = (2 * Math.PI) / Math.max(spec.cells[0], spec.cells[1]) / spec.cell;
    const ks: number[] = [];
    for (let k = kMin; k <= kMax; k *= 1.02) if (keep(k) > 0.01) ks.push(k);
    const n = Math.ceil(p.forget * 10) + 1;
    const out = new Float32Array(n);
    const pad = 0.15 * p.foot_size;
    for (let i = 0; i < n; i++) {
      const age = i / 10;
      let c = 0;
      for (const k of ks) {
        if (Math.exp(-2 * NU * p.damping * k * k * age) < 0.02) continue;
        c = Math.max(c, groupSpeed(k, p.depth));
      }
      out[i] = pad + c * age;
    }
    return out;
  }

  /** The slowest group speed among the wavenumbers a grid keeps (capillary-gravity waves are never slower than about 0.18 m/s). */
  #slowest(spec: FieldGridSpec, keep: (k: number) => number): number {
    const kMax = Math.PI / spec.cell;
    const kMin = (2 * Math.PI) / Math.max(spec.cells[0], spec.cells[1]) / spec.cell;
    let c = Infinity;
    for (let k = kMin; k <= kMax; k *= 1.02) if (keep(k) > 0.01) c = Math.min(c, groupSpeed(k, this.p.depth));
    return c;
  }

  setSteps(steps: Step[]): void {
    this.steps = steps;
    for (const g of this.grids) {
      g.water.setSteps(steps);
      g.weights = new Float32Array(steps.length);
    }
  }

  /** Each step's weight in a grid at time t, for the grid's frame: how far its living waves stand from the grid's edges. */
  #weigh(g: FieldGrid, t: number): void {
    const { origin, rotation } = g.frame;
    const c = Math.cos(rotation);
    const s = Math.sin(rotation);
    const [Lx, Ly] = g.size;
    const ramp = Math.max(0.25, 0.08 * Math.min(Lx, Ly));
    const { forget } = this.p;
    this.steps.forEach((step, i) => {
      const age = t - step.t;
      if (age < -1) {
        g.weights[i] = 1;
        return;
      }
      const dx = step.x - origin[0];
      const dy = step.y - origin[1];
      const u = dx * c + dy * s;
      const v = -dx * s + dy * c;
      const edge = Math.min(u, Lx - u, v, Ly - v);
      const reach = g.reach[Math.min(g.reach.length - 1, Math.max(0, Math.round(age * 10)))]!;
      const inside = smooth(0, ramp, edge - g.spec.fade - reach);
      const ending = smooth(forget, forget - this.options.fadeOut, age);
      g.weights[i] = inside * ending;
    });
  }

  /** The grids' frames for this cook. */
  frames(fine: GridFrame, wide: GridFrame): void {
    this.grids[0].frame = fine;
    this.grids[1].frame = wide;
  }

  /**
   * Cooks both grids at time t into their textures (`fine` of each WaterTextureTargets), weighing every step for each first.
   * Returns which grids had a step pressing. `only`: which of the two are cooked, the other left as it was.
   */
  cook(t: number, targets: [GPUTexture, GPUTexture], encoder?: GPUCommandEncoder, timestampWrites?: [GPUComputePassTimestampWrites | undefined, GPUComputePassTimestampWrites | undefined], only: [boolean, boolean] = [true, true]): [boolean, boolean] {
    return this.grids.map((g, k) => {
      if (!only[k]) return false;
      this.#weigh(g, t);
      const tex: WaterTextureTargets = { fine: targets[k]! } as WaterTextureTargets;
      return g.gpu.cookTextures(t, tex, { origin: g.frame.origin, rotation: g.frame.rotation, weights: g.weights, tiles: false, encoder, timestampWrites: timestampWrites?.[k] });
    }) as [boolean, boolean];
  }

  /**
   * Cooks both grids at time t into their own buffers (`grids[k].gpu.fineBuffer`), in a pass of the caller's; the pads' phases in
   * double precision. Each wave of a step is kept while its group's front, its group speed times the step's age from the pads, is
   * short of the grid's nearest side, fading out over the grid's `fade` as it crosses into the faded margin: so it never reaches the
   * side, and a step's slower waves stay while its fastest have gone (where `cook` lets the whole step go once its fastest living
   * wave could reach the side). A step leaves a grid once even its slowest kept waves would have reached the side. Returns which
   * grids had a step pressing (one that hasn't holds stale values).
   */
  cookBuffers(pass: GPUComputePassEncoder, t: number): [boolean, boolean] {
    const pad = 0.15 * this.p.foot_size;
    return this.grids.map((g) => {
      const { origin, rotation } = g.frame;
      const c = Math.cos(rotation);
      const s = Math.sin(rotation);
      const [Lx, Ly] = g.size;
      const rooms = new Float32Array(this.steps.length);
      this.steps.forEach((step, i) => {
        const age = t - step.t;
        const dx = step.x - origin[0];
        const dy = step.y - origin[1];
        const u = dx * c + dy * s;
        const v = -dx * s + dy * c;
        rooms[i] = Math.min(u, Lx - u, v, Ly - v) - pad;
        const ending = smooth(this.p.forget, this.p.forget - this.options.fadeOut, age);
        g.weights[i] = age < -1 ? 1 : rooms[i]! - g.slowest * Math.max(age, 0) > 0 ? ending : 0;
      });
      const frame: StepsFrame = { origin, rotation, weights: g.weights, rooms, ramp: g.spec.fade };
      return g.gpu.cookSteps(pass, t, frame);
    }) as [boolean, boolean];
  }

  destroy(): void {
    for (const g of this.grids) g.gpu.destroy();
    this.#scratch?.destroy();
  }
}

/** The film's settings for the walker's water: the steps' waves at 4 mm near the walker, on 3 cm out to 30 m, split at 8 to 14 cm. */
export const WALK_FIELD: WaterFieldOptions = {
  fine: { cells: [1024, 1536], cell: 0.004, fade: 0.12 },
  wide: { cells: [1024, 1024], cell: 0.03, fade: 1.0 },
  split: [0.08, 0.14],
  longest: 3,
  fadeOut: 1.5,
};

/** Constants used by readers that weigh things the same way. */
export const FIELD_CONSTANTS = { G, SIGMA_RHO, NU };
