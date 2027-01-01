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
  saySlowCompiles(renderer);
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

/** The renderer's own state between draws, which a nested draw or a compile sets for its work and must give back. */
interface RendererState {
  _callDepth: number;
  _precompilationState: object | null;
  getRenderTarget(): unknown;
  setRenderTarget(target: unknown, face?: number, level?: number): void;
  getActiveCubeFace(): number;
  getActiveMipmapLevel(): number;
  setMRT(mrt: unknown): void;
}

const SLOW_COMPILE_S = 30;
/** Says when a compile takes long: what waits for it (an object shown once its shaders are ready) isn't drawn meanwhile. */
function saySlowCompiles(renderer: WebGPURenderer) {
  const compile = renderer.compileAsync.bind(renderer);
  // Called at once, not after an await: three collects what it compiles from the scene as it is called.
  renderer.compileAsync = async (...args: Parameters<WebGPURenderer["compileAsync"]>) => {
    const slow = setTimeout(() => rendererTrouble(renderer, `a material compile has taken over ${SLOW_COMPILE_S} s; what waits for it isn't drawn yet.`), SLOW_COMPILE_S * 1000);
    try {
      return await compile(...args);
    } finally {
      clearTimeout(slow);
    }
  };
}

/**
 * Before a draw meant for the canvas: the renderer's state as a draw from the top needs it. State left over (a nested
 * render that threw half way; three's compile gives its own back) is put back and said: left, every later frame drew into that render's target
 * and none reached the canvas, so the views kept their last picture while the panels went on working. A render target
 * someone set and hasn't given back yet (a picture read back across an await) is taken off for the draw. Answers how to
 * give that target back after.
 */
export function readyForCanvas(renderer: WebGPURenderer): () => void {
  const state = renderer as unknown as RendererState;
  if (state._precompilationState !== null || state._callDepth !== -1) {
    state._precompilationState = null;
    state._callDepth = -1;
    state.setRenderTarget(null);
    state.setMRT(null);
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
