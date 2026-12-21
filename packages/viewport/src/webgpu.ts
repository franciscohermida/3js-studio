// 3js Studio runs on WebGPU only: no WebGL 2 fallback.
// three's WebGPURenderer switches to WebGL 2 by itself when WebGPU fails to start, and a feature that needs WebGPU
// (compute, code maps, the path tracers' devices) then breaks later and far from the cause. Here it fails at once, with
// why, and the page says what the studio needs.
import { WebGPURenderer } from "three/webgpu";

type Options = ConstructorParameters<typeof WebGPURenderer>[0];

/** A WebGPURenderer that never falls back to WebGL 2: its init() rejects where WebGPU can't start. */
export function webgpuRenderer(options: Options = {}): WebGPURenderer {
  const renderer = new WebGPURenderer({ ...options, forceWebGL: false });
  // The constructor always installs three's WebGL 2 fallback (Renderer's _getFallback); taking it away makes a failed
  // WebGPU start an error rather than a silent switch.
  (renderer as unknown as { _getFallback: unknown })._getFallback = null;
  oneCompileAtATime(renderer);
  return renderer;
}

export { webgpuSupport } from "./support.ts";

/** What a renderer made here got wrong and was put right: its holder says it (the studio's views, on screen). */
export type RendererTrouble = (renderer: WebGPURenderer, message: string) => void;
const troubleListeners = new Set<RendererTrouble>();
/** Hears a renderer's trouble (`rendererTrouble`); answers how to stop. */
export function onRendererTrouble(listener: RendererTrouble): () => void {
  troubleListeners.add(listener);
  return () => troubleListeners.delete(listener);
}
/** Says a renderer's trouble: as a console error (an agent's page_errors reads those) and to whoever listens. */
export function rendererTrouble(renderer: WebGPURenderer, message: string): void {
  console.error(`3js Studio: ${message}`);
  for (const listener of troubleListeners) listener(renderer, message);
}

/** The renderer's own state between draws, which a compile sets for its work and must give back. */
interface RendererState {
  _callDepth: number;
  _precompilationState: object | null;
  getRenderTarget(): unknown;
  setRenderTarget(target: unknown, face?: number, level?: number): void;
  getActiveCubeFace(): number;
  getActiveMipmapLevel(): number;
  getMRT(): unknown;
  setMRT(mrt: unknown): void;
}

/**
 * three's compileAsync (r187) holds the renderer's state (its render target, call depth, MRT, the work item it compiles)
 * across its awaits, in one place on the renderer. Two at once take each other's: one ends the other's item, the other
 * then throws ("Cannot destructure property 'useFrameBufferTarget' of 'this._precompilationState' as it is null") and
 * never gives its state back, so the renderer stays pointed at a nested render's target. Every later frame then drew into
 * that target and none reached the canvas: the views kept their last picture while picking and the panels went on working,
 * a reload no help, as a heavy scene's objects each compile as they land. So compiles here run one after another, and
 * the state is checked after each: anything left is put back as it was before the compile, and said.
 */
function oneCompileAtATime(renderer: WebGPURenderer) {
  const compile = renderer.compileAsync.bind(renderer);
  turns.set(renderer, { queue: Promise.resolve(), compile });
  renderer.compileAsync = (...args: Parameters<WebGPURenderer["compileAsync"]>) => inCompileTurn(renderer, (compile) => compile(...args));
}
type Compile = WebGPURenderer["compileAsync"];
const SLOW_COMPILE_S = 30;
const turns = new WeakMap<WebGPURenderer, { queue: Promise<unknown>; compile: Compile }>();

/**
 * Runs `work` when the renderer's compiles before it are done, with three's own compileAsync to call: for a caller that
 * must set something up just as its compile starts (objects shown for it), since compileAsync takes what it compiles
 * from the scene as it is called. A renderer not made here compiles at once.
 */
export function inCompileTurn<T>(renderer: WebGPURenderer, work: (compile: Compile) => Promise<T>): Promise<T> {
  const turn = turns.get(renderer);
  if (!turn) return work(renderer.compileAsync.bind(renderer));
  const state = renderer as unknown as RendererState;
  const run = turn.queue.then(async () => {
    const before = { depth: state._callDepth, target: state.getRenderTarget(), face: state.getActiveCubeFace(), level: state.getActiveMipmapLevel(), mrt: state.getMRT() };
    // The ones after wait for this one: one that doesn't end holds back what they would show, which is said.
    const slow = setTimeout(() => rendererTrouble(renderer, `a material compile has taken over ${SLOW_COMPILE_S} s; what waits for it isn't drawn yet.`), SLOW_COMPILE_S * 1000);
    try {
      return await work(turn.compile);
    } finally {
      clearTimeout(slow);
      if (state._precompilationState !== null || state._callDepth !== before.depth) {
        state._precompilationState = null;
        state._callDepth = before.depth;
        state.setRenderTarget(before.target, before.face, before.level);
        state.setMRT(before.mrt);
        rendererTrouble(renderer, "compiling materials left the renderer drawing somewhere other than the canvas; it was put back.");
      }
    }
  });
  turn.queue = run.catch(() => undefined);
  return run;
}

/**
 * Before a draw meant for the canvas: the renderer's state as a draw from the top needs it. A call depth left over (a nested
 * render or a compile that threw half way) is put back and said; a render target someone set and hasn't given back yet (a
 * picture read back across an await) is taken off for the draw. Answers how to give that target back after.
 */
export function readyForCanvas(renderer: WebGPURenderer): () => void {
  const state = renderer as unknown as RendererState;
  if (state._precompilationState === null && state._callDepth !== -1) {
    state._callDepth = -1;
    state.setRenderTarget(null);
    rendererTrouble(renderer, "the views were drawing into a leftover render target, not the canvas; they draw to the canvas again.");
    return () => {};
  }
  const target = state.getRenderTarget();
  if (target === null) return () => {};
  const face = state.getActiveCubeFace();
  const level = state.getActiveMipmapLevel();
  state.setRenderTarget(null);
  return () => state.setRenderTarget(target, face, level);
}
