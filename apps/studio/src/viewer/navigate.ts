// Moving round a scene with a mouse or with fingers: a drag orbits, two fingers (or the middle or right button, or Shift) pan, a pinch or the
// wheel zooms, all through the viewport's own View. A press that hasn't moved is a click, which is the page's to use.
import { View } from "@3js-studio/viewport";
import * as THREE from "three";

/** How far a press moves before it is a drag, in pixels: a finger is less steady. */
const SLOP = { mouse: 4, touch: 10 };

export interface Moves {
  /** The view was moved by hand. */
  moved(): void;
  /** A press let go where it was, with no other finger down. */
  clicked(at: PointerEvent): void;
  /** The pointer over the scene with nothing pressed. */
  over(at: PointerEvent): void;
  /** A press on something the page drags itself; it has the pointer until it is let go. */
  taken(at: PointerEvent): { to(at: PointerEvent): void; end(): void } | null;
}

export function navigate(canvas: HTMLCanvasElement, view: View, on: Moves): () => void {
  const down = new Map<number, { x: number; y: number; from: [number, number]; pans: boolean }>();
  let still = false;
  let held: ReturnType<Moves["taken"]> = null;
  const stop = new AbortController();
  const listen = <K extends keyof HTMLElementEventMap>(kind: K, does: (e: HTMLElementEventMap[K]) => void, options: AddEventListenerOptions = {}) => canvas.addEventListener(kind, does, { ...options, signal: stop.signal });
  const place = (x: number, y: number): [number, number] => {
    const r = canvas.getBoundingClientRect();
    return [((x - r.left) / r.width) * 2 - 1, 1 - ((y - r.top) / r.height) * 2];
  };
  /** Two fingers: their middle, and how far apart. */
  const pair = () => {
    const [a, b] = [...down.values()];
    return { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2, apart: Math.max(Math.hypot(a!.x - b!.x, a!.y - b!.y), 1) };
  };
  listen("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    down.set(e.pointerId, { x: e.clientX, y: e.clientY, from: [e.clientX, e.clientY], pans: e.button === 1 || e.button === 2 || e.shiftKey });
    still = down.size === 1 && e.button === 0;
    if (down.size > 1) {
      held?.end();
      held = null;
    } else if (e.button === 0 && !e.shiftKey) held = on.taken(e);
  });
  listen("pointermove", (e) => {
    const was = down.get(e.pointerId);
    if (!was) return void (e.pointerType === "mouse" && !down.size && on.over(e));
    if (still && Math.hypot(e.clientX - was.from[0], e.clientY - was.from[1]) < (e.pointerType === "touch" ? SLOP.touch : SLOP.mouse)) return;
    const first = still;
    still = false;
    const before = down.size > 1 ? pair() : null;
    // The way it went before it counted as a drag isn't jumped over all at once.
    const [dx, dy] = first ? [0, 0] : [e.clientX - was.x, e.clientY - was.y];
    [was.x, was.y] = [e.clientX, e.clientY];
    if (held) return held.to(e);
    const height = canvas.clientHeight;
    if (before) {
      if (down.size > 2) return;
      const now = pair();
      view.pan(now.x - before.x, now.y - before.y, height);
      view.zoom(before.apart / now.apart, ...place(now.x, now.y));
    } else if (was.pans) view.pan(dx, dy, height);
    else view.orbit(dx, dy);
    on.moved();
  });
  for (const kind of ["pointerup", "pointercancel"] as const)
    listen(kind, (e) => {
      if (!down.delete(e.pointerId)) return;
      held?.end();
      held = null;
      if (still && kind === "pointerup") on.clicked(e);
      still = false;
    });
  listen("wheel", (e) => {
    e.preventDefault();
    // Lines or pages, in a browser that says so; a pinch on a trackpad comes as a wheel with Ctrl.
    const by = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1) * (e.ctrlKey ? 6 : 1);
    view.zoom(Math.exp(THREE.MathUtils.clamp(by, -400, 400) * 0.0012), ...place(e.clientX, e.clientY));
    on.moved();
  }, { passive: false });
  listen("contextmenu", (e) => e.preventDefault());
  // The keys, for who has no mouse: the canvas takes the focus.
  listen("keydown", (e) => {
    const step = 40;
    const turn: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const by = turn[e.key];
    if (by) (e.shiftKey ? view.pan(...by, canvas.clientHeight) : view.orbit(...by));
    else if (e.key === "+" || e.key === "=") view.zoom(0.85);
    else if (e.key === "-") view.zoom(1 / 0.85);
    else return;
    e.preventDefault();
    on.moved();
  });
  return () => stop.abort();
}
