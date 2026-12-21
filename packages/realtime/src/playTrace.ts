// A whole visit's frames, at the player's pace (frameTrace.ts times each GPU pass; this is the visit as a player meets it): how long each frame took to come (the time between two animation frames, what a
// player feels), the processor's share of it, the GPU's where timestamps are on, and what was happening, so the worst frames can
// be named with their cause.

export interface PlayedFrame {
  /** Index from the start of the trace. */
  i: number;
  /** Milliseconds since the last frame (requestAnimationFrame to requestAnimationFrame). */
  interval: number;
  /** Milliseconds the page's own work for this frame took on the processor. */
  cpu: number;
  /**
   * Milliseconds on the GPU: its passes' timestamps summed, each pass only in frames it runs (0 when not measured). The cost to trust:
   * it agrees with the GPU's busy share over a trace. A frame's span to the queue's "done" in a loop paced by the display measures the
   * wait for the display too (highest where least is drawn), and frames drawn back to back leave the GPU idling at a low clock (they
   * measure the page's round trips): neither is the GPU's cost.
   */
  gpu: number;
  /** What the piece was doing: its phase and anything that happened this frame (a step, a sound, a load). */
  phase: string;
  events: string[];
}

export class PlayTrace {
  readonly frames: PlayedFrame[] = [];
  #pending: string[] = [];
  on = false;
  /** Notes something that happened, for the next frame recorded. */
  note(event: string): void {
    if (this.on) this.#pending.push(event);
  }
  record(interval: number, cpu: number, gpu: number, phase: string): PlayedFrame | null {
    if (!this.on) return null;
    const f: PlayedFrame = { i: this.frames.length, interval, cpu, gpu, phase, events: this.#pending };
    this.frames.push(f);
    this.#pending = [];
    return f;
  }
  clear(): void {
    this.frames.length = 0;
    this.#pending = [];
  }
  /** The frames over `budget` × `over` ms, worst first, and a summary by phase. */
  summary(budget: number, over = 1.5) {
    const worst = [...this.frames].sort((a, b) => b.interval - a.interval).slice(0, 20);
    const byPhase: Record<string, { frames: number; mean: number; p99: number; max: number; over: number }> = {};
    for (const phase of new Set(this.frames.map((f) => f.phase))) {
      const xs = this.frames.filter((f) => f.phase === phase).map((f) => f.interval).sort((a, b) => a - b);
      byPhase[phase] = { frames: xs.length, mean: xs.reduce((a, b) => a + b, 0) / xs.length, p99: xs[Math.floor(xs.length * 0.99)] ?? 0, max: xs.at(-1) ?? 0, over: xs.filter((x) => x > budget * over).length };
    }
    return { frames: this.frames.length, budget, limit: budget * over, over: this.frames.filter((f) => f.interval > budget * over).length, worst, byPhase };
  }
}
