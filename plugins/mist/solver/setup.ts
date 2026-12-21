// What the solver takes: one plain description of a simulation, in the scene's world (metres, Max's axes, Z up), built either from
// the scene's objects (studio/simulator.ts: the simulator's box, its emitters, its solids, the scene's footsteps) or by hand. Plain TypeScript: no studio, no GPU.
//
// The grid is the simulator's box: `nx` × `ny` cells of `dx` across, from its corner, turned `yaw` about Z; the air reaches past the
// steam's `top` by 0.4 m (rounded up to a size the transform takes), its last 0.33 m stilling it, and the floor and the lid are
// mirrors. Along X and Y the grid wraps, its sides stilled over ramps (`damp`), so air leaves an open side as if nothing were
// there. Every field lives behind the cell index (solver.ts `Grid`), so a sparse domain can replace the dense box.

/** A ramp along one of the box's own axes: [a0, a1] rising from 0 to 1 near its low side, [b0, b1] falling to 0 near its high side. */
export type Ramps = [a0: number, a1: number, b0: number, b1: number];

/** Where the steam can be, in the box's own coordinates (metres from its corner): droplets go past `kill`, fade over `fade`. */
export interface SteamEdges {
  /** [low x, high x, low y, high y]: a droplet past one goes. */
  kill: [number, number, number, number];
  /** How a droplet's share fades toward the sides, along X and Y. */
  fadeX: Ramps;
  fadeY: Ramps;
}

/** A source of steam and warmth: a soft patch, its half sizes the patch's spread (it reaches √6 of them), on a level at `z`. */
export interface Emitter {
  x: number;
  y: number;
  z: number;
  /** Half sizes along its own X and Y. */
  hx: number;
  hy: number;
  /** Its turn about Z, degrees. */
  yaw: number;
  steam: number;
  warmth: number;
  /** Which noise it breathes with: two emitters with one variation breathe alike. */
  variation: number;
  /** Steam scaled by a map over its patch: `size` × `size` values, row by row along its own X then Y, from −√6 to √6 half sizes; per frame where it changes. */
  map?: { size: number; frames: Map<number, Float32Array> | Float32Array };
}

/** A solid's place at a frame: where its centre is, its axes (unit, in the world), and how it moves to the next frame. */
export interface Pose {
  centre: [number, number, number];
  /** Its own X, Y and Z in the world, unit length. */
  axes: [[number, number, number], [number, number, number], [number, number, number]];
  /** Its turning speed (radians a second of air, about an axis through `pivot`) and its sliding speed, metres a second of air. */
  spin: [number, number, number];
  pivot: [number, number, number];
  slide: [number, number, number];
}

/** Something the air goes round: a box, or any shape as a field of how deep each place is inside it. */
export interface Solid {
  name: string;
  shape: { kind: "box"; half: [number, number, number] } | { kind: "field"; field: DepthField };
  /** It moves: its hold reaches a tenth of a cell further out. */
  moving: boolean;
  /** Droplets inside it go (deeper than 6 mm), and none are born inside it. */
  stopsDroplets: boolean;
  blocksBirth: boolean;
  /** Its pose at each frame from the air's first (index 0) on; one pose holds throughout. */
  poses: Pose[];
}

/** How deep each place is inside a shape (negative outside), on a grid in its own space; clamped to a few cells either way. */
export interface DepthField {
  /** Its corner in its own space, its cell, its cells along x, y and z. */
  corner: [number, number, number];
  cell: number;
  size: [number, number, number];
  depth: Float32Array;
}

/** The one who walks: a soft upright body the air goes round, along [seconds, x, y] rows (linear between). */
export interface Walker {
  rows: [number, number, number][];
  strength: number;
  radius: number;
}

export interface Setup {
  /** The grid's corner in the world (its low x, low y, floor), its turn about Z (degrees), cell, cells along x and y. */
  corner: [number, number, number];
  yaw: number;
  dx: number;
  nx: number;
  ny: number;
  /** The steam's height above the floor: the air goes on 0.4 m above it. */
  top: number;
  /** The air stilled toward the box's sides, in its own coordinates: along X and along Y. */
  dampX: Ramps;
  dampY: Ramps;
  steam: SteamEdges;
  /** The frames: the air's first, the droplets' first, the first and last written. */
  airFrom: number;
  dropFrom: number;
  from: number;
  to: number;
  /** How much of a second the air lives in a second of film. */
  pace: number;
  seed: number;
  emitters: Emitter[];
  grain: number;
  warmGrain: number;
  buoyancy: number;
  stir: number;
  stirSize: number;
  cooling: number;
  swirl: number;
  smooth: number;
  surfaceDrag: number;
  /** The steady drift in the world (m/s along X and Y) and its wandering. */
  wind: [number, number];
  gust: number;
  solids: Solid[];
  walker: Walker | null;
  droplets: {
    count: number;
    life: number;
    dry: number;
    warm: number;
    fine: number;
    fineSize: number;
    spread: number;
    spreadSoft: number;
    softShare: number;
    low: number;
    leave: number;
  };
  /** The frames' voxels: their corner in the box's own coordinates and their size, and what a droplet's whole weight puts into one. */
  voxel: { corner: [number, number, number]; size: number; unit: number };
}

/** Lengths the pressure's transform takes: products of 2, 3 and 5, up to 1024 along a line (its mirror included along Z). */
export function fftSize(n: number): number {
  for (let m = Math.max(2, Math.ceil(n)); m <= 1024; m++) {
    let r = m;
    for (const p of [2, 3, 5]) while (r % p === 0) r /= p;
    if (r === 1) return m;
  }
  throw new Error(`${n} cells along a side: the solver takes up to 1024`);
}

/** The radices a line of `n` is transformed in (4s first, then 2, 3 and 5). */
export function radices(n: number): number[] {
  const out: number[] = [];
  let r = n;
  while (r % 4 === 0) {
    out.push(4);
    r /= 4;
  }
  for (const p of [2, 3, 5])
    while (r % p === 0) {
      out.push(p);
      r /= p;
    }
  if (r !== 1) throw new Error(`${n} isn't a product of 2, 3 and 5`);
  return out;
}

/** The air's cells: kept (the steam's height, `top` over the cell) and simulated (to the lid, with its mirror a size the transform takes). */
export function heightOf(top: number, dx: number): { kz: number; nz: number } {
  const kz = Math.round(top / dx);
  let nz = Math.ceil((top + 0.4) / dx);
  while (fftSize(2 * nz) !== 2 * nz) nz++;
  // the stilling under the lid takes its top 0.33 m: the steam's top stays 0.4 m under the lid (to half a cell)
  if (kz < 2 || (nz - kz) * dx < 0.4 - 0.5 * dx - 1e-9) throw new Error(`top ${top} m: the steam must leave the stilling layer above it`);
  return { kz, nz };
}

/** How many frames of air a setup steps: from its first to two past the last written. */
export const airFrames = (s: Setup) => s.to + 2 - s.airFrom + 1;

/** A setup's pose of a solid at a frame (the last one holds past the end). */
export const poseAt = (solid: Solid, frame: number, airFrom: number): Pose => solid.poses[Math.min(Math.max(frame - airFrom, 0), solid.poses.length - 1)]!;

/** The GPU memory a setup asks for, bytes: the air and its transform, two frames of it kept for the droplets, the droplets, the frames' leaves. */
export function memoryOf(s: Setup): { air: number; droplets: number; frames: number } {
  const { nz } = heightOf(s.top, s.dx);
  const cells = s.nx * s.ny * nz;
  const air = cells * 4 * 4 * 2 + cells * 16 + cells * 4 + cells * 2 * 8 * 4 + cells * 16 * 2;
  const droplets = s.droplets.count * 24;
  return { air, droplets, frames: 0 };
}
