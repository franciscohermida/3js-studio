// One place that is always there to be found, in a dark world with no edge: something shows it from afar (a beam of light, a sound), and whoever
// walks toward that finds the place. While any of it is in view it stays where it is. Once it is lost to sight and the walker has gone on
// without it, it goes ahead of the way they now walk and look, and comes out of the dark there; so there is never a second one, nor one nearer than
// the one that was followed, and no way they choose is the wrong one.
//
// Plain logic, nothing drawn: the page says what is in view, and shows the place at the `level` told here. No randomness of its own: a visit's
// draws are the same each time, so a capture can be made again.
import { type Place, wrapAngle } from "./place.ts";

/** Metres and seconds. */
export interface LeadingPlaceSettings {
  /** How far ahead the first one is, and between what distances the next are; how far to either side of straight ahead. */
  first: number;
  ahead: readonly [number, number];
  aside: number;
  /** The way it faces in the world (radians), the same wherever it stands. */
  yaw: number;
  /** How far the walker goes on once it is lost to sight before it moves; and from one within `near` metres, which may only be being walked round. */
  leave: number;
  near: number;
  leaveNear: number;
  /** One watched while backing away is let go past this. */
  far: number;
  /** How long it takes to come out of the dark, and to go back into it. */
  fadeIn: number;
  fadeOut: number;
  /** How far off the way they look it may go (radians): backing away or strafing, the way they walk alone would leave it out of their sight for good. */
  turn: number;
}

export class LeadingPlace {
  readonly settings: LeadingPlaceSettings;
  /** How far it has come out of the dark, 0 to 1. */
  level = 0;
  /** A number of this one's own, 0 to 1, for what should differ from one to the next. */
  seed = 0.37;
  /** Being let go (settings.far). */
  going = false;
  #draws = 1;
  /** Where the walker was when it was lost to sight, null while any of it is in view. */
  #lostAt: { x: number; y: number } | null = null;

  constructor(settings: LeadingPlaceSettings) {
    this.settings = settings;
  }

  /** The next of a visit's draws, 0 to 1. */
  #draw(): number {
    let h = Math.imul(this.#draws++, 0x9e3779b1) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
  }

  /** The first one, for a visit begun at `from` looking along `yaw`: the same one every time. */
  begin(from: { x: number; y: number }, yaw: number): Place {
    this.#draws = 1;
    return this.#ahead(from, yaw, this.settings.first);
  }

  /** One `ahead` metres on the way `yaw` faces, in the dark there. */
  #ahead(from: { x: number; y: number }, yaw: number, ahead: number): Place {
    const aside = (this.#draw() * 2 - 1) * this.settings.aside;
    const [fx, fy] = [-Math.sin(yaw), Math.cos(yaw)];
    this.level = 0;
    this.seed = this.#draw();
    this.going = false;
    this.#lostAt = null;
    return { x: from.x + fx * ahead + fy * aside, y: from.y + fy * ahead - fx * aside, yaw: this.settings.yaw };
  }

  /** Comes on out of the dark, wherever anyone looks (before there is a walker). */
  rise(dt: number): void {
    this.level = Math.min(1, this.level + dt / this.settings.fadeIn);
  }

  /**
   * `dt` seconds on: the place at `at`, the walker at `from` looking along `yaw`, `inView` whether any of it shows. Answers where it stands now
   * if it has gone ahead of them, or null while it stays.
   */
  update(dt: number, at: Place, from: { x: number; y: number }, yaw: number, inView: () => boolean): Place | null {
    const S = this.settings;
    const d = Math.hypot(at.x - from.x, at.y - from.y);
    if (d > S.far) this.going = true;
    this.level = this.going ? Math.max(0, this.level - dt / S.fadeOut) : Math.min(1, this.level + dt / S.fadeIn);
    if (inView()) {
      this.#lostAt = null;
      return null;
    }
    this.#lostAt ??= { x: from.x, y: from.y };
    const [ox, oy] = [from.x - this.#lostAt.x, from.y - this.#lostAt.y];
    if (Math.sqrt(ox * ox + oy * oy) <= (d < S.near ? S.leaveNear : S.leave)) return null;
    const off = Math.max(-S.turn, Math.min(S.turn, wrapAngle(Math.atan2(-ox, oy) - yaw)));
    return this.#ahead(from, yaw + off, S.ahead[0] + (S.ahead[1] - S.ahead[0]) * this.#draw());
  }
}
