// The hands of someone walking, as what they ask for: keys (WASD or the arrows, Shift to run), a mouse held by the page or dragged, the right button
// to look closer, and fingers: one that comes down on the left half of the screen walks, one on the right looks, a tap acts. The page says when
// the walk takes hands at all, and what a click, a tap or another key does.
import type { WalkWish } from "./walker.ts";

export const WALK_INPUT = {
  /** How far the view turns (radians) for a pixel of a held mouse, and of one dragged. */
  held: 0.0022,
  dragged: 0.0038,
  /** For a finger's sweep across half the screen (radians): about a third of the way round; less of it up and down. */
  sweep: 2.1,
  sweepUp: 0.8,
  /** The walking thumb, in CSS pixels from where it came down: still within `dead`, running past `run`. */
  stick: { dead: 12, run: 95 },
  /** A finger down and up within this long (ms) and this near (px) is a tap. */
  tap: { ms: 260, px: 12 },
};

export interface WalkInputPage {
  /** Whether the walk takes hands now, and whether the page is held still (then nothing counts but Escape). */
  walking(): boolean;
  paused(): boolean;
  /** The view turned by hand, radians. */
  turn(yaw: number, pitch: number): void;
  /** How much of a mouse's turn counts: less while looking closer, in step with the view's width. */
  turnShare(): number;
  /** A click or a tap: true when the page has taken it for something of its own. */
  act(): boolean;
  /** Any press, whether the walk takes it or not (a browser lets sound start only from one). */
  pressed(): void;
  /** A key that isn't Escape, after the walk has had it. */
  key(e: KeyboardEvent): void;
  /** Escape, with the mouse free. */
  escape(): void;
  /** The mouse taken back by the player while walking (Escape, another window), or the page left (another tab, a phone's lock). */
  left(): void;
  /** The mouse was held or let go, or the first finger came down: what the page says may change. */
  changed(): void;
}

export class WalkInput {
  readonly keys = new Set<string>();
  /** The right button is held: the page looks closer. */
  closer = false;
  /** The first touch was a finger's: the page's words are for hands, and it never holds the mouse. */
  touch: boolean;
  /** The mouse is held by the page. */
  held = false;
  readonly #canvas: HTMLCanvasElement;
  readonly #page: WalkInputPage;
  readonly #off = new AbortController();
  #dragging = false;
  #last: [number, number] = [0, 0];
  #stick: { id: number; x0: number; y0: number; x: number; y: number } | null = null;
  #looking: { id: number; x: number; y: number } | null = null;
  readonly #downAt = new Map<number, { t: number; x: number; y: number }>();

  constructor(canvas: HTMLCanvasElement, page: WalkInputPage, touch = false) {
    this.#canvas = canvas;
    this.#page = page;
    this.touch = touch;
  }

  /** Takes hands from here on, until `dispose`. */
  listen(): void {
    const { signal } = this.#off;
    window.addEventListener("keydown", (e) => this.#keyDown(e), { signal });
    window.addEventListener("keyup", (e) => void this.keys.delete(e.code), { signal });
    this.#canvas.addEventListener("pointerdown", (e) => this.#down(e), { signal });
    window.addEventListener("pointermove", (e) => this.#move(e), { signal });
    window.addEventListener("pointerup", (e) => this.#up(e), { signal });
    window.addEventListener("pointercancel", (e) => this.#up(e), { signal });
    // A window that loses the keyboard never hears its keys let go.
    window.addEventListener("blur", () => this.keys.clear(), { signal });
    document.addEventListener("visibilitychange", () => document.hidden && this.#page.left(), { signal });
    this.#canvas.addEventListener("contextmenu", (e) => e.preventDefault(), { signal });
    document.addEventListener("pointerlockchange", () => this.#locked(), { signal });
  }
  dispose(): void {
    this.#off.abort();
  }

  /** What the hands ask for now. */
  wish(): WalkWish {
    const has = (...k: string[]) => k.some((x) => this.keys.has(x));
    let forward = (has("KeyW", "ArrowUp") ? 1 : 0) - (has("KeyS", "ArrowDown") ? 1 : 0);
    let right = (has("KeyD", "ArrowRight") ? 1 : 0) - (has("KeyA", "ArrowLeft") ? 1 : 0);
    // A thumb pushed out from where it came down: the way it points, running when it is pushed far.
    const s = this.#stick;
    const push = s ? Math.hypot(s.x, s.y) : 0;
    if (s && push > WALK_INPUT.stick.dead) {
      forward -= s.y / push;
      right += s.x / push;
    }
    return { forward, right, running: has("ShiftLeft", "ShiftRight") || push > WALK_INPUT.stick.run };
  }

  /** Everything let go. */
  clear(): void {
    this.keys.clear();
    this.#dragging = false;
    this.closer = false;
    this.#stick = null;
  }

  /** Holds the mouse, so the view turns with no button down. */
  hold(): void {
    // Never when a script drives the page (checks and captures): a test window would hold the person's mouse.
    if (navigator.webdriver || this.touch || !this.#page.walking() || document.pointerLockElement === this.#canvas) return;
    // Refused (a browser that won't, or one asked again within a second of Escape): dragging still turns the view, and a click asks again.
    try {
      void (this.#canvas.requestPointerLock?.() as Promise<void> | undefined)?.catch?.(() => undefined);
    } catch {
      // the older form throws
    }
  }
  letGo(): void {
    if (document.pointerLockElement === this.#canvas) document.exitPointerLock?.();
  }
  #locked(): void {
    const had = this.held;
    this.held = document.pointerLockElement === this.#canvas;
    // Let go by the player, not by the page, which has left the walk by then.
    if (had && !this.held && this.#page.walking()) this.#page.left();
    this.#page.changed();
  }

  #keyDown(e: KeyboardEvent): void {
    if (e.code === "Escape") {
      // With the mouse held, the browser lets it go first (`left` then).
      if (!e.repeat && !this.held) this.#page.escape();
      return;
    }
    if (this.#page.paused() || e.ctrlKey || e.metaKey || e.altKey) return;
    this.keys.add(e.code);
    if (e.code.startsWith("Arrow") && this.#page.walking()) e.preventDefault();
    this.#page.key(e);
  }

  #down(e: PointerEvent): void {
    if (this.#page.paused()) return;
    this.#page.pressed();
    if (!this.#page.walking()) return;
    if (e.pointerType === "touch") return this.#fingerDown(e);
    if (e.button === 2) {
      this.closer = true;
      return;
    }
    if (this.#page.act()) return;
    this.#dragging = true;
    this.#last = [e.clientX, e.clientY];
    this.hold();
  }
  #move(e: PointerEvent): void {
    if (!this.#page.walking() || this.#page.paused()) return;
    if (e.pointerType === "touch") return this.#fingerMove(e);
    // A button pressed while another is held comes as a move (the buttons' chord), not a press.
    this.closer = (e.buttons & 2) !== 0;
    const k = this.#page.turnShare();
    if (this.held) this.#page.turn(-e.movementX * WALK_INPUT.held * k, -e.movementY * WALK_INPUT.held * k);
    else if (this.#dragging) {
      this.#page.turn(-(e.clientX - this.#last[0]) * WALK_INPUT.dragged * k, -(e.clientY - this.#last[1]) * WALK_INPUT.dragged * k);
      this.#last = [e.clientX, e.clientY];
    }
  }
  #up(e: PointerEvent): void {
    if (e.pointerType === "touch") return this.#fingerUp(e);
    if (e.button === 2) this.closer = false;
    else this.#dragging = false;
  }

  #fingerDown(e: PointerEvent): void {
    if (!this.touch) {
      this.touch = true;
      this.#page.changed();
    }
    this.#downAt.set(e.pointerId, { t: performance.now(), x: e.clientX, y: e.clientY });
    if (e.clientX < window.innerWidth / 2 && !this.#stick) this.#stick = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: 0, y: 0 };
    else if (!this.#looking) this.#looking = { id: e.pointerId, x: e.clientX, y: e.clientY };
  }
  #fingerMove(e: PointerEvent): void {
    if (this.#stick?.id === e.pointerId) {
      this.#stick.x = e.clientX - this.#stick.x0;
      this.#stick.y = e.clientY - this.#stick.y0;
    } else if (this.#looking?.id === e.pointerId) {
      const k = WALK_INPUT.sweep / Math.min(480, Math.max(280, window.innerWidth / 2));
      this.#page.turn(-(e.clientX - this.#looking.x) * k, -(e.clientY - this.#looking.y) * k * WALK_INPUT.sweepUp);
      this.#looking.x = e.clientX;
      this.#looking.y = e.clientY;
    }
  }
  #fingerUp(e: PointerEvent): void {
    const down = this.#downAt.get(e.pointerId);
    this.#downAt.delete(e.pointerId);
    if (this.#stick?.id === e.pointerId) this.#stick = null;
    if (this.#looking?.id === e.pointerId) this.#looking = null;
    const { ms, px } = WALK_INPUT.tap;
    if (e.type === "pointerup" && down && performance.now() - down.t < ms && Math.hypot(e.clientX - down.x, e.clientY - down.y) < px) this.#page.act();
  }
}
