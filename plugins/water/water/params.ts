// The water's settings, by the names in film/params.json (studio/surface.ts says what each does), and the steps it reads. Plain TypeScript.
import FILM_JSON from "../film/params.json" with { type: "json" };

export interface Pad {
  ahead: number;
  out: number;
  width: number;
  length: number;
  delay: number;
  weight: number;
  lift: number;
}

export interface Draught {
  gain: number;
  centre: [number, number];
  pace: number;
  lasts: number;
  calm: number;
  settles: number;
  door: string;
  from: number;
}

export interface BreathParams {
  slope: number;
  wavelengths: [number, number];
  tilt: number;
  along: number;
  wind: number;
  seed: number;
  tiles: [number, number];
  turn: number;
  cells: number;
  patch: number;
  cover: [number, number];
  calm: number;
  drift: number;
  change: number;
  rings: number;
  mesh: { to: number; rows: number; columns: number };
  rise?: [number, number][];
  bend?: number;
  bend_radius: number;
  bend_centre: [number, number];
  draught?: Draught;
}

export interface WaterParams {
  cell: number;
  /** x0, x1, y0, y1: the area where steps make waves, metres. */
  domain: [number, number, number, number];
  margin: number;
  depth: number;
  strength: number;
  foot_size: number;
  foot: Record<string, Pad>;
  toe_out: number;
  variation: number;
  lift_after: number;
  edge: number;
  damping: number;
  fade: number;
  forget: number;
  shutter: number;
  max_slope: number;
  ambient: { slope: number; wavelength: number; spread: number; tile: number; seed: number; wind: number; cells?: number };
  mesh: {
    pixel: number;
    rows: number;
    columns: number;
    fov: number;
    near: number;
    foot: number;
    cell: [number, number][];
    waves_to: number;
    split: number;
    path: [[number, number], number];
    path_margin: number;
    far: number;
    average: number;
    flat: [number, number];
  };
  material: { base_color: string; base_weight: number; specular_roughness: number; specular_ior: number };
  far_steps: { lens: [number, number]; from: number; size: number; strength: number };
  soft: number;
  press: number;
  breath?: BreathParams;
}

/** The defaults: the settings of the film this water was made for (film/params.json, README.md). */
export const FILM = FILM_JSON as unknown as WaterParams;

/** A step as the water reads it: when (seconds), where (metres, in the water's space), which foot, how hard, and which way the walk goes (degrees from +x). */
export interface Step {
  t: number;
  x: number;
  y: number;
  foot: "left" | "right";
  strength: number;
  heading: number;
  /**
   * What seeds the step's own variation of its pads (the original seeds step i with 1000 + i). Left out, the step's index in its
   * list, as the original; a list that drops its oldest steps as new ones come (a walk) gives each step a seed of its own, so
   * its pads don't change when an earlier step leaves the list.
   */
  seed?: number;
  /**
   * Where `far_steps` measures the step's distance from (the film's lens, so that far steps read in its frame): left out, the
   * film's `far_steps.lens`; null, nowhere, so the step keeps its own size and strength (a walker's own steps, under their eyes).
   */
  lens?: [number, number] | null;
}

/** A step as a steps file holds it: time or frame, place, and the foot and heading when known. */
export interface StepIn {
  t?: number;
  time?: number;
  frame?: number;
  x: number;
  y: number;
  foot?: string | null;
  strength?: number;
  heading?: number | null;
}

export const FPS = 30;

/** The original's `load_steps`: sorted by time, each foot and heading read from its neighbours where not given. */
export function loadSteps(raw: StepIn[]): Step[] {
  const out = raw.map((s) => ({
    t: s.t ?? s.time ?? (s.frame ?? 0) / FPS,
    x: s.x,
    y: s.y,
    foot: (s.foot ?? null) as string | null,
    strength: s.strength ?? 1,
    heading: (s.heading ?? null) as number | null,
  }));
  // A stable sort.
  out.sort((a, b) => a.t - b.t);
  const xs = out.map((s) => s.x);
  for (let i = 0; i < out.length; i++) {
    const s = out[i]!;
    if (s.foot === null) {
      const near = [i - 1, i + 1].filter((j) => j >= 0 && j < xs.length).map((j) => xs[j]!);
      s.foot = !near.length || s.x >= near.reduce((a, b) => a + b, 0) / near.length ? "left" : "right";
    }
    s.foot = String(s.foot).toLowerCase().startsWith("l") ? "left" : "right";
    if (s.heading === null) {
      let a = Math.max(0, i - 1);
      let b = Math.min(out.length - 1, i + 1);
      if (out.length > 2 && b - a < 2) [a, b] = i === 0 ? [0, 2] : [out.length - 3, out.length - 1];
      const d = [out[b]!.x - out[a]!.x, out[b]!.y - out[a]!.y] as const;
      s.heading = Math.hypot(d[0], d[1]) > 1e-6 ? Math.atan2(d[1], d[0]) * (180 / Math.PI) : -90;
    }
  }
  return out as Step[];
}
