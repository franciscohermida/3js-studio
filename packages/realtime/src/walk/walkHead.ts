// The walker's head as they wade: where the eye is off the body's even way, from the steps themselves. It moves the eye and never turns the view:
// a walker's own eyes and neck take the head's tilt out before it is seen, and a picture that rolls with each step reads as a ship.
//
// - Between two landings the body rides up over the planted leg and down again (`rise`), highest halfway: twice a stride.
// - Each landing (`land`, the very one that sounds and rings the water) sends the weight down into the leg: a soft dip that comes back slowly
//   (`dip` over `settle`), as water holds it. A footfall that sounds heavier dips deeper.
// - The weight goes over to the foot that landed, and the head with it (`sway`): once a stride.
// - All of it comes and goes with how fast the walker goes (`ease`), and a breath lies under it always.
//
// Heights and distances are eased twice over (critically damped), so nothing has a corner. No three.js here.

/** Metres and seconds, at the walk's speed. */
export interface WalkHeadSettings {
  rise: number;
  dip: number;
  settle: number;
  sway: number;
  /** How long the head trails the body up and down, and over to a side; and how long all of it takes to come and go. */
  follow: number;
  shift: number;
  ease: number;
  /** The walk's speed (m/s), how many times that a run's is, and how many times a walk's motion a run has. */
  walk: number;
  fast: number;
  run: number;
  /** The breath: how high, and how long. */
  breath: number;
  breathe: number;
}
export const HEAD: WalkHeadSettings = { rise: 0.019, dip: 0.009, settle: 0.15, sway: 0.0125, follow: 0.05, shift: 0.17, ease: 0.22, walk: 1.65, fast: 1.88, run: 1.45, breath: 0.002, breathe: 4.2 };

const STEP = 1 / 240;

/** A value following another through two equal eases of `trail` seconds each. */
class Follow {
  x = 0;
  mid = 0;
  to(target: number, trail: number, dt: number): number {
    const k = Math.exp(-dt / trail);
    const u = dt / trail;
    this.x = target + (this.x - target + (this.mid - target) * u) * k;
    this.mid = target + (this.mid - target) * k;
    return this.x;
  }
}

export class WalkHead {
  readonly settings: WalkHeadSettings;
  /** How far the eye is up, and to the right (metres). */
  up = 0;
  right = 0;
  /** All of it, over the walk's own (the setting; 0 for none). */
  amount = 1;
  readonly #pace = new Follow();
  readonly #arc = new Follow();
  readonly #side = new Follow();
  // The dip: the load a landing puts on the leg, going by itself, and the head after it, so the dip begins as softly as it ends.
  #load = 0;
  readonly #dip = new Follow();
  #foot = 0;
  // This step's own: how high it rides, how far it goes over.
  #high = 1;
  #wide = 1;
  #clock = 0;
  #seed = 9;

  constructor(settings: WalkHeadSettings) {
    this.settings = settings;
  }

  #draw(): number {
    this.#seed = (this.#seed * 16807) % 2147483647;
    return this.#seed / 2147483647;
  }

  /** A foot has landed, `weight` its heaviness as it sounds (1 the middle one). */
  land(foot: "left" | "right", weight = 1): void {
    this.#foot = foot === "right" ? 1 : -1;
    this.#high = 0.82 + 0.36 * this.#draw();
    this.#wide = 0.75 + 0.5 * this.#draw();
    const S = this.settings;
    // As much as takes the head `dip` down at its lowest, `settle` after the landing (three equal eases: t²/2 · e^−t, 2/e² at t = 2).
    this.#load += (S.dip * this.#size() * weight ** 1.5 * Math.E ** 2) / 2;
  }

  /** How much of a walk this is: 0 standing, 1 walking, `run` running. */
  #size(): number {
    const S = this.settings;
    const p = Math.max(0, this.#pace.x);
    return p <= 1 ? p : 1 + ((p - 1) / (S.fast - 1)) * (S.run - 1);
  }

  /** The head `dt` seconds on, the body going at `speed` (m/s), `along` of the way (0 to 1) from the last landing to the next. */
  update(dt: number, speed: number, along: number): void {
    const S = this.settings;
    const n = Math.max(1, Math.ceil(dt / STEP));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.#pace.to(speed / S.walk, S.ease, h);
      const size = this.#size();
      const p = Math.min(1, Math.max(0, along)) * 2 - 1;
      this.#arc.to(S.rise * size * this.#high * (1 / 3 - p * p), S.follow, h);
      this.#side.to(S.sway * Math.min(size * size, 1.2) * this.#wide * this.#foot, S.shift, h);
      const tau = S.settle / 2;
      this.#load *= Math.exp(-h / tau);
      this.#dip.to(this.#load, tau, h);
      this.#clock += h;
    }
    const breath = S.breath * Math.sin((2 * Math.PI * this.#clock) / S.breathe);
    this.up = this.amount * (this.#arc.x - this.#dip.x + breath);
    this.right = this.amount * this.#side.x;
  }

  /** Still again, as before the first step. */
  reset(): void {
    for (const f of [this.#pace, this.#arc, this.#side, this.#dip]) f.x = f.mid = 0;
    this.#load = this.#foot = this.up = this.right = 0;
  }
}
