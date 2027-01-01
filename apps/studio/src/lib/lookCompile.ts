// A look waits for its shaders without holding the page or the connection it came through. A shader first asked for by the draw
// that needs it is compiled there and then: a new function took the graphics driver half a minute, every frame waited with it, and
// the agent was told of a failure when its connection gave up at 20 s. So a look has it compiled first, apart from the drawing,
// waits as long as it may, and otherwise says that it compiles; asked again, it finds what the first one began.
import * as THREE from "three";

import { viewports } from "./studio.ts";

/** How long a look takes at most by itself, in seconds: under what a caller waits, with time left to draw and to send. */
export const LOOK_SECONDS = 15;
/** When a look asked for now must answer (performance.now()): `waitSeconds` as the caller gave it, up to five minutes. */
export const answerBy = (a: Record<string, unknown>, from = performance.now()): number => from + 1000 * (typeof a.waitSeconds === "number" && a.waitSeconds > 0 ? Math.min(300, a.waitSeconds) : LOOK_SECONDS);
export const left = (until: number): number => Math.max(0, until - performance.now());

/** What earlier looks began and the driver is still on. three counts a pipeline under way as there, so a draw now would leave out what wears it. */
let under: Promise<void> | null = null;

async function within(work: Promise<void>, ms: number): Promise<boolean> {
  let timer = 0;
  const late = new Promise<false>((done) => (timer = window.setTimeout(done, ms, false)));
  return Promise.race([work.then(() => true), late]).finally(() => window.clearTimeout(timer));
}

/** Has `compile` done before `until`, after what is under way already: whether it is. It goes on where it isn't. */
export async function compiledAhead(until: number, compile: () => Promise<void>): Promise<boolean> {
  while (under) if (!(await within(under, left(until)))) return false;
  // What can't be compiled is the draw's to say.
  const mine: Promise<void> = compile().catch((error: unknown) => console.warn("3js Studio: a look's shaders couldn't be compiled ahead:", error)).finally(() => {
    if (under === mine) under = null;
  });
  under = mine;
  // Nothing to compile, it is done in a moment, however late it is.
  return within(mine, Math.max(300, left(until)));
}

/**
 * Compiles what draws `scene` through `camera` into a target like the looks' own. three lists the objects and their materials as it is
 * called, but writes each one's shader in its turn, from the light as it is by then: a look with a light of its own, which the scene
 * is given back from at once, had the views' shaders compiled for it, and its own by the draw. `ownLight` keeps the light as it is now.
 */
export function compileInto(target: THREE.RenderTarget, scene: THREE.Scene, camera: THREE.Camera, ownLight = false): Promise<void> {
  const { renderer } = viewports.value!;
  const was = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  const lit = ownLight ? litAsNow(scene) : null;
  try {
    return (lit ? renderer.compileAsync(lit.content, camera, lit.scene) : renderer.compileAsync(scene, camera)).finally(() => target.dispose());
  } finally {
    lit?.putBack();
    renderer.setRenderTarget(was);
  }
}

/** A scene lit as `scene` is now, by copies of its lights that cast no shadow, and what `scene` draws, its own lights out of it until `putBack`. */
function litAsNow(scene: THREE.Scene): { scene: THREE.Scene; content: THREE.Object3D; putBack: () => void } {
  const own = new THREE.Scene();
  for (const key of ["environment", "environmentIntensity", "environmentNode", "background", "backgroundNode", "backgroundBlurriness", "backgroundIntensity", "fog", "fogNode"]) {
    const value = (scene as unknown as Record<string, unknown>)[key];
    if (value !== undefined) (own as unknown as Record<string, unknown>)[key] = value;
  }
  own.environmentRotation.copy(scene.environmentRotation);
  own.backgroundRotation.copy(scene.backgroundRotation);
  const lights: THREE.Light[] = [];
  scene.traverseVisible((o) => (o as THREE.Light).isLight && lights.push(o as THREE.Light));
  // In the order three takes them, by their ids: a shader names what it reads as it comes to it.
  for (const light of lights.sort((a, b) => a.id - b.id)) {
    const copy = light.clone(false) as THREE.Light & { colorNode?: unknown };
    copy.castShadow = false;
    // What three's copy leaves: the function a light's cone or picture is.
    const { colorNode } = light as typeof copy;
    if (colorNode) copy.colorNode = colorNode;
    own.add(copy);
  }
  // Not a scene to three, so it lists these under the one above; they stay the children of their own.
  const content = new THREE.Object3D();
  content.children = scene.children;
  // Out by its layer: hidden, a light would take what hangs from it along.
  const layers = lights.map((light) => light.layers.mask);
  for (const light of lights) light.layers.mask = 0;
  return { scene: own, content, putBack: () => lights.forEach((light, k) => (light.layers.mask = layers[k]!)) };
}

/** The answer of a look that would have to wait longer: not a failure, and nothing to change. `what` waits for it. */
export const stillCompiling = (what: string, about: Record<string, unknown> = {}) => ({
  content: [{ type: "text" as const, text: JSON.stringify({ ...about, compiling: `The graphics driver is still compiling ${what}. Nothing is wrong and nothing was drawn: it goes on by itself, and the same look has it once it is done. Ask again in a few seconds, or with waitSeconds to wait longer in one call.`, askAgainInSeconds: 5 }) }],
});
