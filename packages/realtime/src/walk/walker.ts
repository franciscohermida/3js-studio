// Someone walking, seen from their own eyes: where they stand, which way they look, the steps they take and where each of those puts the eye.
// The page gives what they ask for each frame (WalkInput, or keys of its own), says what each footfall is made of (its sound, its ring in the
// water), and draws from `eye`.
//
// Everything is on the ground in Max's axes (metres, Z up); the view's turns are three's (yaw about Y, 0 down Max's +Y, + to the left; pitch up).
import { HEAD, WalkHead, type WalkHeadSettings } from "./walkHead.ts";
import { wrapAngle } from "../place.ts";

export type Gait = "still" | "walk" | "run";

/** Metres, seconds and radians. */
export interface WalkerSettings {
  /** The eyes above the ground, standing. */
  eye: number;
  /** Metres a second, and from one footfall to the next. */
  walk: { speed: number; stride: number };
  run: { speed: number; stride: number };
  /** Where a foot lands: ahead of the body along the way it goes, and to its own side. */
  foot: { ahead: number; aside: number };
  /** How far down and up the view turns. */
  pitch: [number, number];
  /**
   * How long the view trails the hand that turns it, so a turn starts and stops as a head's does and a mouse's own small jerks don't show: a
   * critically damped follow, two equal eases one after the other, which can't go past where the hand stopped. A steady turn is this far behind;
   * once the hand stops, a tenth of the turn is left after twice this. 0 is the hand as it is.
   */
  viewEase: number;
  /** What the steps do to the eye; a walker of other speeds gives it theirs. */
  head: WalkHeadSettings;
}

export const WALKER: WalkerSettings = {
  eye: 1.56,
  walk: { speed: 1.65, stride: 0.72 },
  run: { speed: 3.1, stride: 1.02 },
  foot: { ahead: 0.3, aside: 0.1 },
  pitch: [-1.12, 1.05],
  viewEase: 0.09,
  head: HEAD,
};

/** A foot landing: where, and the way its toes point (Max's angle, radians). */
export interface Footfall {
  x: number;
  y: number;
  heading: number;
  foot: "left" | "right";
  gait: "walk" | "run";
}

/** What the walker asks for: forward and to the right, −1 to 1 each and more together, and whether to run. */
export interface WalkWish {
  forward: number;
  right: number;
  running: boolean;
}

/** Something round in the way. */
export interface Post {
  x: number;
  y: number;
  radius: number;
}

export class Walker {
  readonly settings: WalkerSettings;
  /** Where they stand, and which way they look. */
  x = 0;
  y = 0;
  yaw = 0;
  pitch = 0;
  /** Metres walked. */
  walked = 0;
  readonly head: WalkHead;
  /**
   * The eye as last drawn, on the ground and its height, the view's turns, and how fast each goes (a second), for a camera that takes over from it
   * without a jump. `at` is how long it has been followed (s), −1 for not yet.
   */
  readonly eye = { x: 0, y: 0, h: 0, yaw: 0, pitch: 0, roll: 0, vx: 0, vy: 0, vh: 0, yawRate: 0, pitchRate: 0, at: -1 };
  /** Where the hand has turned the view to, and the first of the two eases on the way there. */
  readonly #hand = { yaw: 0, pitch: 0, midYaw: 0, midPitch: 0 };
  /** Metres since the last footfall. */
  #stride = 0;
  #next: "left" | "right" = "right";
  readonly #landed: (f: Footfall) => number;

  /** `landed`: told of each footfall as it happens; answers how heavy it came out (1 the middle one), which the head dips by. */
  constructor(settings: WalkerSettings, landed: (f: Footfall) => number) {
    this.settings = { ...settings };
    this.head = new WalkHead(settings.head);
    this.#landed = landed;
    this.eye.h = settings.eye;
  }

  /** Standing at (x, y), looking a way, as if nothing had been walked. */
  reset(x: number, y: number, yaw: number, pitch: number): void {
    this.x = x;
    this.y = y;
    this.look(yaw, pitch);
    this.walked = 0;
    this.#stride = 0;
    this.eye.at = -1;
    this.head.reset();
  }

  /** The view turned by hand (radians): it follows. */
  turnByHand(yaw: number, pitch: number): void {
    const h = this.#hand;
    const [down, up] = this.settings.pitch;
    h.yaw += yaw;
    h.pitch = Math.max(down, Math.min(up, h.pitch + pitch));
  }

  /** The view set to look a way at once, the hand with it. */
  look(yaw: number, pitch: number): void {
    this.yaw = yaw;
    this.pitch = pitch;
    Object.assign(this.#hand, { yaw, pitch, midYaw: yaw, midPitch: pitch });
  }

  /** The view `dt` seconds nearer to where the hand turned it, the same at any frame rate. */
  #follow(dt: number): void {
    const h = this.#hand;
    const ease = this.settings.viewEase;
    if (ease <= 0.001) {
      this.look(h.yaw, h.pitch);
      return;
    }
    // Two eases of rate w = 2 / the trail, one following the other, both exact over the step.
    const x = (2 * dt) / ease;
    const k = Math.exp(-x);
    const at = (now: number, mid: number, to: number) => [to + (now - to + (mid - to) * x) * k, to + (mid - to) * k] as const;
    [this.yaw, h.midYaw] = at(this.yaw, h.midYaw, h.yaw);
    [this.pitch, h.midPitch] = at(this.pitch, h.midPitch, h.pitch);
  }

  /** `dt` seconds of walking as they wish, round what stands in the way. Answers how they went. */
  update(dt: number, wish: WalkWish, posts: Post[] = []): Gait {
    this.#follow(dt);
    const S = this.settings;
    const len = Math.hypot(wish.forward, wish.right);
    const gait = wish.running ? "run" : "walk";
    // Forward and right for the view's turn.
    const fx = -Math.sin(this.yaw);
    const fy = Math.cos(this.yaw);
    const rx = fy;
    const ry = -fx;
    const [x0, y0] = [this.x, this.y];
    if (len > 0) {
      const dx = ((fx * wish.forward + rx * wish.right) / len) * S[gait].speed * dt;
      const dy = ((fy * wish.forward + ry * wish.right) / len) * S[gait].speed * dt;
      let nx = this.x + dx;
      let ny = this.y + dy;
      for (const p of posts) {
        const ex = nx - p.x;
        const ey = ny - p.y;
        const d = Math.hypot(ex, ey);
        if (d >= p.radius) continue;
        // Round it, not stopped by it: back out to its edge, keeping the part of the step along it, so they slide round at the speed they walk.
        nx = p.x + (ex / Math.max(d, 1e-4)) * p.radius;
        ny = p.y + (ey / Math.max(d, 1e-4)) * p.radius;
      }
      const moved = Math.hypot(nx - this.x, ny - this.y);
      this.x = nx;
      this.y = ny;
      this.walked += moved;
      this.#go(moved, dx / Math.max(moved, 1e-6), dy / Math.max(moved, 1e-6), gait);
    }
    this.#see(dt, Math.hypot(this.x - x0, this.y - y0), this.#stride / S[gait].stride, 0);
    return len > 0 ? gait : "still";
  }

  /** From here on the page leads them (`led`), from a standing start. */
  beginLed(): void {
    this.#stride = 0;
  }

  /** `dt` seconds of being led: put at a place looking a way, stepping as far as that takes them, the body `lean` metres forward of where it stands. */
  led(dt: number, to: { x: number; y: number; yaw: number; pitch: number }, lean = 0): void {
    const moved = Math.hypot(to.x - this.x, to.y - this.y);
    this.x = to.x;
    this.y = to.y;
    // The step is taken the way they faced as it began.
    if (moved > 1e-5) this.#go(moved, -Math.sin(this.yaw), Math.cos(this.yaw), "walk");
    this.yaw = to.yaw;
    this.pitch = to.pitch;
    this.#see(dt, moved, this.#stride / this.settings.walk.stride, lean);
  }

  /** `moved` metres on the way (wx, wy): a footfall when it makes a stride. */
  #go(moved: number, wx: number, wy: number, gait: "walk" | "run"): void {
    const { foot } = this.settings;
    this.#stride += moved;
    if (this.#stride < this.settings[gait].stride) return;
    this.#stride -= this.settings[gait].stride;
    const [fx, fy] = [-Math.sin(this.yaw), Math.cos(this.yaw)];
    const side = this.#next === "right" ? foot.aside : -foot.aside;
    // A little ahead along the way they go, the toes the way they face.
    this.land({ x: this.x + wx * foot.ahead + fy * side, y: this.y + wy * foot.ahead - fx * side, heading: Math.atan2(fy, fx), foot: this.#next, gait });
    this.#next = this.#next === "right" ? "left" : "right";
  }

  /** A foot landing, wherever it does: the page hears of it, and the head takes its weight. */
  land(f: Footfall): void {
    this.head.land(f.foot, this.#landed(f));
  }

  /** The eye drawn where the head has it, `along` of the way to the next landing: its place moves, the view's angle doesn't. */
  #see(dt: number, moved: number, along: number, lean: number): void {
    const head = this.head;
    if (dt > 0) head.update(dt, moved / dt, along);
    const [s, c] = [Math.sin(this.yaw), Math.cos(this.yaw)];
    this.#track(this.x - s * lean + c * head.right, this.y + c * lean + s * head.right, this.settings.eye + head.up, dt);
  }

  #track(x: number, y: number, h: number, dt: number): void {
    const { yaw, pitch, eye: e } = this;
    if (e.at < 0 || dt <= 0) {
      Object.assign(e, { x, y, h, yaw, pitch, roll: 0, vx: 0, vy: 0, vh: 0, yawRate: 0, pitchRate: 0, at: 0 });
      return;
    }
    // The place and height move smoothly: their last step is their rate. A mouse turns in steps: its rates are smoothed.
    const k = 1 - Math.exp(-dt / 0.06);
    e.vx = (x - e.x) / dt;
    e.vy = (y - e.y) / dt;
    e.vh = (h - e.h) / dt;
    e.yawRate += (wrapAngle(yaw - e.yaw) / dt - e.yawRate) * k;
    e.pitchRate += ((pitch - e.pitch) / dt - e.pitchRate) * k;
    Object.assign(e, { x, y, h, yaw, pitch, roll: 0 });
    e.at += dt;
  }
}
