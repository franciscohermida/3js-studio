// A run of the solver: the air from its first frame to two past the last written, the droplets on it from their first frame, each
// frame written as soon as its droplets are out. The air and the droplets go together, two frames apart (the droplets read the air
// between every second frame), so nothing but the frames leaves the GPU. Plain TypeScript: the studio (studio/runs.ts) and the
// checks run it, each saying where a frame goes.
import type { FrameOut, MistSolver } from "./solver.ts";

export type Stage = "air" | "droplets" | "frames";

export interface Progress {
  stage: Stage;
  /** The frame of air stepped, the droplets' frame, the frames written so far. */
  air: number;
  drops: number;
  written: number[];
  seconds: number;
}

export interface RunHooks {
  /** Writes a frame; the run steps on while it is written, one frame at a time. */
  write(out: FrameOut): Promise<void>;
  progress?(p: Progress): void;
  /** Asked between frames: true stops the run there, the frames written kept. */
  stopping?(): boolean;
}

/** Runs from where the solver stands (its start, or a checkpoint) to the setup's last frame; answers whether it reached it. */
export async function run(solver: MistSolver, hooks: RunHooks): Promise<{ finished: boolean; written: number[]; seconds: number }> {
  const s = solver.setup;
  const t0 = performance.now();
  const written: number[] = [];
  let writing: Promise<void> = Promise.resolve();
  const say = () => {
    const stage: Stage = solver.dropsAt < s.dropFrom ? "air" : solver.dropsAt < s.from ? "droplets" : "frames";
    hooks.progress?.({ stage, air: solver.airAt, drops: solver.dropsAt, written: [...written], seconds: (performance.now() - t0) / 1000 });
  };
  for (let fi = solver.airAt + 1; fi <= s.to + 2; fi++) {
    solver.stepAir(fi);
    if ((fi - s.airFrom) % 2 !== 0) continue;
    solver.keepAir();
    // the two frames the earlier kept frame and this one cover
    for (const f of [fi - 2, fi - 1]) {
      if (f <= solver.dropsAt || f < s.dropFrom || f > s.to) continue;
      solver.stepDroplets(f);
      if (f >= s.from) {
        await writing;
        const out = await solver.frame(f);
        writing = hooks.write(out).then(() => {
          written.push(f);
        });
      }
    }
    if ((fi - s.airFrom) % 8 === 0) {
      await solver.device.queue.onSubmittedWorkDone();
      say();
    }
    // a stop takes effect at a kept frame: the droplets then stand two frames of air behind, as a checkpoint holds them
    if (hooks.stopping?.()) {
      await writing;
      say();
      return { finished: false, written, seconds: (performance.now() - t0) / 1000 };
    }
  }
  await writing;
  await solver.device.queue.onSubmittedWorkDone();
  say();
  return { finished: true, written, seconds: (performance.now() - t0) / 1000 };
}
