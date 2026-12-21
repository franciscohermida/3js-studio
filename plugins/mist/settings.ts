// Mist's settings: the defaults, the way the one who walks follows the
// footsteps, and where a simulator's frames go. Plain TypeScript: no studio, no GPU.

/** The simulator's defaults for its air and droplets: thin steam on cold water, as the film had it (README.md). */
export const FILM = {
  seed: 5,
  pace: 0.75,
  spot_grain: 0.03,
  warm_grain: 0.11,
  buoyancy: 0.28,
  stir: 0.36,
  stir_size: 0.18,
  cooling: 0.45,
  swirl: 2.5,
  smooth: 0.15,
  surface_drag: 4.0,
  breeze: [0.035, -0.015] as [number, number],
  gust: 0.11,
  fill: 290,
  life: 7.0,
  dry: 1.0,
  warm: 0.5,
  fine: 0.013,
  fine_size: 0.05,
  spread: 0.0028,
  spread_soft: 0.019,
  low: 0.4,
  soft_share: 0.6,
  leave: 0.045,
};

/** Frames a second the simulator keeps . */
export const FPS = 30;

/**
 * The way the one who walks takes: from where they start, over each step a moment (0.05 s) after it lands,
 * on for a second past the last at the last step's pace; every 30th of a second, smoothed over 21 of them (a Hann window). Steps are
 * [seconds, x, y]; starts the same, before the first step (none: a second before it, one step back along the walk).
 */
export function walkRows(steps: [number, number, number][], starts: [number, number, number][] = []): [number, number, number][] {
  if (!steps.length) return [];
  const way: [number, number, number][] = steps.map(([t, x, y]) => [t + 0.05, x, y]);
  if (starts.length) way.unshift(...starts);
  else {
    const [t0, x0, y0] = way[0]!;
    const [t1, x1, y1] = way[1] ?? [t0 + 1, x0, y0 - 0.7];
    const k = 1 / Math.max(t1 - t0, 1e-3);
    way.unshift([t0 - 1, x0 - (x1 - x0) * k, y0 - (y1 - y0) * k]);
  }
  const [ta, xa, ya] = way.at(-2) ?? way.at(-1)!;
  const [tb, xb, yb] = way.at(-1)!;
  const pace = tb > ta ? 1 / (tb - ta) : 0;
  way.push([tb + 1, xb + (xb - xa) * pace, yb + (yb - ya) * pace]);
  const interp = (t: number, k: 1 | 2) => {
    if (t <= way[0]![0]) return way[0]![k];
    for (let i = 1; i < way.length; i++) if (t <= way[i]![0]) return way[i - 1]![k] + ((way[i]![k] - way[i - 1]![k]) * (t - way[i - 1]![0])) / (way[i]![0] - way[i - 1]![0]);
    return way.at(-1)![k];
  };
  // numpy's arange(start, stop, 1/30), its hanning(21) normalised, edges held.
  const step = 1 / FPS;
  const n = Math.ceil((way.at(-1)![0] - way[0]![0]) / step);
  const ts = Array.from({ length: n }, (_, i) => way[0]![0] + i * step);
  const hann = Array.from({ length: 21 }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 20));
  const sum = hann.reduce((a, b) => a + b, 0);
  const smooth = (v: number[]) => v.map((_, i) => hann.reduce((a, w, j) => a + (w / sum) * v[Math.min(Math.max(i + j - 10, 0), v.length - 1)]!, 0));
  const xs = smooth(ts.map((t) => interp(t, 1)));
  const ys = smooth(ts.map((t) => interp(t, 2)));
  return ts.map((t, i) => [t, xs[i]!, ys[i]!]);
}

/** A simulator's cache folder in the project, from its object's name. */
export const cacheFolder = (name: string) => `assets/mist/${name.replace(/[^\w .-]+/g, "_").trim() || "Mist"}`;
