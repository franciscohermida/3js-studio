// The page's quality, one rung at a time, from the picture as it was made to one a slow GPU can draw, and which rung holds a smooth frame. A rung
// is how finely the frame is drawn, and over how many frames the work that is the same at any size is shared out (a simulation's: water's waves
// are nine million points of a transform a frame), since on a small GPU fewer pixels alone would never be enough. Shared over `share` frames,
// each part of it is worked out every that many frames and held between (waterFrames.ts waterTurn).
//
// Before play the rung is found by drawing (`fit`); in play it follows the frames (`frame`): down when they run late, up again when the GPU says
// it has room, and left alone when going down changes nothing (a display that runs at 30, a page held up by something else).

export interface Rung {
  /** The frame's width and height, a share of the screen's. */
  scale: number;
  /** Over how many frames the work of fixed size is shared out. */
  share: 1 | 2 | 3;
}
export const RUNGS: readonly Rung[] = [
  { scale: 1, share: 1 },
  { scale: 0.85, share: 1 },
  { scale: 0.72, share: 1 },
  { scale: 0.72, share: 2 },
  { scale: 0.6, share: 2 },
  { scale: 0.5, share: 2 },
  { scale: 0.5, share: 3 },
  { scale: 0.4, share: 3 },
  { scale: 0.32, share: 3 },
];

/** A frame's length to hold (ms): 60 a second. */
const FRAME = 1000 / 60;
/** What is looked at before the rung is changed again: this many frames, or this long (ms) of fewer. */
const LOOK = { frames: 45, ms: 900, least: 6 };
/** How long (ms) a new rung is left to settle before it is looked at: its first frames make its targets. */
const SETTLE = 200;

const middle = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1] ?? 0;
/** How long frames take, a few hitches left out. An average, not the middle one: every other frame late looks fine by its middle. */
const pace = (a: number[]) => {
  const kept = [...a].sort((x, y) => x - y).slice(0, Math.ceil(a.length * 0.95));
  return kept.reduce((s, x) => s + x, 0) / kept.length;
};

export class QualityLadder {
  at = 0;
  /** Held where it is (a rung asked for, a capture). */
  held = false;
  #intervals: number[] = [];
  #gpu: number[] = [];
  #looked = 0;
  #easy = 0;
  #before: { rung: number; interval: number } | null = null;
  #inVain = 0;
  /** Not above this rung for some looks more: climbing to the one over it made frames late. */
  #top = 0;
  #topFor = 0;
  #climbed = false;
  #wait = 0;

  get rung(): Rung {
    return RUNGS[this.at]!;
  }

  /**
   * Finds the first rung before play: `draw` draws some frames at the rung set and answers how long one took on the GPU (ms). Answers the
   * time at the rung it ends on, so a page that can't be drawn at all fast enough is known before it starts.
   */
  async fit(draw: () => Promise<number>): Promise<number> {
    let ms = await draw();
    while (!this.held && ms > FRAME * 0.9 && this.at < RUNGS.length - 1) {
      this.at = Math.min(RUNGS.length - 1, this.at + (ms > 4 * FRAME ? 4 : ms > 2 * FRAME ? 2 : 1));
      ms = await draw();
    }
    return ms;
  }

  /** A frame shown `interval` ms after the last, the GPU's own time for it if it is known (ms, 0 if not). Answers whether the rung changed. */
  frame(interval: number, gpu: number): boolean {
    // A tab that was away, or a hitch of its own, says nothing of the GPU.
    if (this.held || interval > 400) return false;
    if (this.#wait > 0) {
      this.#wait -= interval;
      return false;
    }
    this.#intervals.push(interval);
    if (gpu > 0) this.#gpu.push(gpu);
    this.#looked += interval;
    if (this.#intervals.length < LOOK.frames && !(this.#looked > LOOK.ms && this.#intervals.length >= LOOK.least)) return false;
    this.#looked = 0;
    const typical = pace(this.#intervals);
    const work = middle(this.#gpu);
    this.#intervals = [];
    this.#gpu = [];
    // Going down did nothing, time after time: the GPU isn't what holds the frames up. Not judged while its own time says it is: frames wait for
    // the display's beat, so one of 30 ms and one of 20 both take two.
    if (this.#before) {
      this.#inVain = typical > this.#before.interval * 0.93 && work < FRAME * 0.8 ? this.#inVain + 1 : 0;
      if (this.#inVain >= (work > 0 ? 2 : 4)) {
        this.at = this.#before.rung;
        this.#before = null;
        this.held = true;
        return true;
      }
    }
    if (typical > FRAME * 1.12 && this.at < RUNGS.length - 1) {
      if (this.#climbed) {
        this.#top = this.at + 1;
        this.#topFor = 40;
      }
      this.#climbed = false;
      this.#easy = 0;
      this.#before = { rung: this.#before && this.#inVain ? this.#before.rung : this.at, interval: typical };
      return this.#to(this.at + (Math.max(work, work > 0 ? 0 : typical) > FRAME * 1.5 ? 2 : 1));
    }
    this.#before = null;
    this.#inVain = 0;
    this.#climbed = false;
    if (this.#topFor > 0 && --this.#topFor === 0) this.#top = 0;
    // Room to spare for a while: by the GPU's own time, since a frame that waits for the display always looks just long enough. With most of
    // it to spare, whatever held the frames up was something else's and has gone: up sooner, and two at once.
    this.#easy = typical < FRAME * 1.06 && work > 0 && work < FRAME * 0.5 ? this.#easy + 1 : 0;
    const plenty = work < FRAME * 0.3;
    if (this.#easy >= (plenty ? 2 : 5) && this.at > this.#top) {
      this.#easy = 0;
      this.#climbed = true;
      return this.#to(Math.max(this.#top, this.at - (plenty ? 2 : 1)));
    }
    return false;
  }

  /** Goes down to a rung found before for what comes next, unless it is there or lower already. */
  down(rung: number): void {
    if (!this.held && rung > this.at) this.#to(rung);
  }

  #to(rung: number): boolean {
    this.at = Math.max(0, Math.min(RUNGS.length - 1, rung));
    this.#wait = SETTLE;
    return true;
  }
}
