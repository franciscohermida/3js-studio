// A Dust object's settings: what fills the air, and what makes the motes. Millimetres and seconds. Only what places, sizes, shapes and
// moves the motes is here: how a real-time layer draws them (level, soft_help, shoulder, glint, amount, haze) is kept with the shot it
// draws (packages/realtime dust.ts).

export interface DustSettings {
  /** Another handful of dust. */
  seed: number;
  /** Motes a litre before the clumping thins them. */
  per_litre: number;
  /** How uneven: drifts and empty air between. */
  clumps: number;
  /** The drifts' size, mm. */
  clump_size: number;
  /** The middle size, mm (a mote's width), how unlike each other, the largest. */
  size: number;
  size_spread: number;
  size_most: number;
  /** The share that are flat flakes, which turn (`turn`, turns a second about their own axis). */
  flakes: number;
  turn: number;
  /** The share that are bent threads of lint. */
  fibres: number;
  /** The room's drift, mm/s (Max's axes, in the object's space); the eddies' speed and size; each mote's own wandering; its settling. */
  drift: [number, number, number];
  air: number;
  air_size: number;
  wander: number;
  settle: number;
  /** The large faint ones by the lens: how many, from and to (mm from the lens), their sizes. */
  near: number;
  near_from: number;
  near_to: number;
  near_size: [number, number];
  /** Their own level where a real-time layer draws them, and how a mote is known as one of them. */
  near_level: number;
  /** The share clearly longer than wide, and how unlike each other their glow is (for the real-time layer). */
  long: number;
  uneven: number;
  shoulder: number;
  /** Time: how fast it runs, the frames a second, and the frame its time begins at. */
  pace: number;
  fps: number;
  start: number;
  /** What it fills: the camera's view between From and To (mm along its aim), widened by Margin; or its own box (mm). */
  fill: "view" | "box";
  view_from: number;
  view_to: number;
  margin: number;
  box: [number, number, number];
}

/** The defaults: a close-up's dust, sparse enough to be noticed after a second and not at once. */
export const FILM: DustSettings = {
  seed: 4,
  per_litre: 11,
  clumps: 1.5,
  clump_size: 130,
  size: 0.05,
  size_spread: 0.75,
  size_most: 0.45,
  flakes: 0.35,
  turn: 1.25,
  fibres: 0.05,
  drift: [-7.0, 1.5, -2.5],
  air: 9.0,
  air_size: 130,
  wander: 2.6,
  settle: 1.2,
  near: 5,
  near_from: 170,
  near_to: 330,
  near_size: [0.2, 0.42],
  near_level: 0.0035,
  long: 0.4,
  uneven: 0.7,
  shoulder: 0.14,
  pace: 1.0,
  fps: 30,
  start: 0,
  fill: "view",
  view_from: 300,
  view_to: 1500,
  margin: 1.35,
  box: [1000, 1000, 1000],
};

/** The lens the view is filled for, in the object's space (mm, Max's axes): where it is, its axes, and its frame. */
export interface DustView {
  eye: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
  fwd: [number, number, number];
  /** Film width over focal length: the frame's width a millimetre away. */
  k: number;
  /** The frame's height over its width. */
  aspect: number;
}
