// The real-time post: the light in the fog and the steam laid over the picture, then the scene's look record
// through the finish both outputs share (look.ts, the same steps the frame window runs): bloom, the shadows' cool lean, the toe,
// the amber shoulder, vignette, the sRGB encoding and the grain.
import * as THREE from "three";
import { PostProcessing, type StorageTexture, type WebGPURenderer } from "three/webgpu";
import {
  clamp,
  dot,
  float,
  Fn,
  fract,
  max,
  min,
  mix,
  pass,
  screenUV,
  select,
  sin,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { int, textureLoad } from "three/tsl";
import type { LookRecord } from "@3js-studio/scene";
import { fogPointGlow } from "./shaders/filmLamps.ts";
import type { LitAir } from "./litAir.ts";
import { LookFinish, plainEncode } from "./look.ts";

export class RealtimePostProcess {
  readonly pipeline: PostProcessing;
  private readonly scenePass: ReturnType<typeof pass>;
  private readonly steamTexNode: ReturnType<typeof texture>;

  readonly #steamOn = uniform(1.0);
  readonly #raw = uniform(0.0);
  readonly #fade = uniform(0.0);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  #linear: any;
  readonly #finish: LookFinish;

  /** A light in even fog (fogPointGlow): its place and intensity in the lamps' space, the fog, the occluders, the eye. */
  readonly #fog = {
    light: uniform(new THREE.Vector3()),
    intensity: uniform(new THREE.Vector3()),
    sigma: uniform(1 / 300),
    g: uniform(0.6),
    eye: uniform(new THREE.Vector3()),
    viewToShot: uniform(new THREE.Matrix4()),
    projInv: uniform(new THREE.Matrix4()),
    occ: uniform(new THREE.Vector2()),
    reach: uniform(30),
    /** Steps along each ray: none while the light is off (the pass then costs nothing). */
    steps: uniform(0),
  };
  #fogTable: THREE.Texture | null = null;

  constructor(renderer: WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera, initialSteamTex: StorageTexture, lampTable?: THREE.Texture, air?: LitAir) {
    this.scenePass = pass(scene, camera);
    const picture = this.scenePass.getTextureNode("output");
    // The light in the fog (a light inside even fog holding the eye: the glow gathering round the doorway by the light's falloff and
    // its shafts through the opening), along each pixel's ray to what it meets, at most `reach` metres.
    let fogLight: any = vec3(0);
    if (lampTable && air) {
      const f = this.#fog;
      const ndc = vec4(screenUV.x.mul(2).sub(1), float(1).sub(screenUV.y.mul(2)), 1, 1);
      const vd = f.projInv.mul(ndc);
      const dirView = vd.xyz.div(vd.w).normalize();
      const viewZ = this.scenePass.getViewZNode();
      const tMax = min(viewZ.div(min(dirView.z, -1e-4)), f.reach);
      const dir = f.viewToShot.mul(vec4(dirView, 0)).xyz.normalize();
      const jitter = fract(sin(dot(screenUV, vec2(12.9898, 78.233))).mul(43758.5453));
      fogLight = fogPointGlow({ tab: textureLoad(lampTable), o: f.eye, dir, tMax, L: f.light, I: f.intensity, sigma: f.sigma, g: f.g, occStart: int(f.occ.x), occCount: int(f.occ.y), mask: int(1).toUint(), steps: int(f.steps), jitter, seen: int(0).toUint(), ...air.args() });
    }
    const sceneColor = vec4(picture.rgb.add(fogLight), 1.0);
    this.steamTexNode = texture(initialSteamTex, screenUV);
    const steamNode = this.steamTexNode as unknown as ReturnType<typeof vec4>;
    const steamOn = this.#steamOn;

    // The steam over the picture, scene · veil + light, in linear light. In a function with the scene's colour
    // held in a variable: read on both sides of the mix, it was worked out twice, its light in the fog with it.
    this.#linear = Fn(() => {
      const base = sceneColor.rgb.toVar();
      return mix(base, base.mul(steamNode.w).add(steamNode.xyz), steamOn);
    })();
    this.#finish = new LookFinish(this.#linear);
    this.pipeline = new PostProcessing(renderer, vec4(0, 0, 0, 1));
    // The finish encodes and adds its grain after encoding: no colour transform of three's on top.
    this.pipeline.outputColorTransform = false;
  }

  /** The output: the look's finish, or with the post off the plain encoded light (the same picture), faded to black by `fade`. */
  #build(look: LookRecord, width: number): void {
    const raw = this.#raw;
    const fade = float(1).sub(this.#fade);
    const select3 = select as unknown as (...a: unknown[]) => ReturnType<typeof vec3>;
    this.pipeline.outputNode = vec4(this.#finish.node(look, width, (finished, linear) => select3(raw.greaterThan(0.5), plainEncode(linear), finished).mul(fade)), 1);
    this.pipeline.needsUpdate = true;
  }

  /** Swaps the active steam StorageTexture (ping-pong output) with zero shader recompilation. */
  setSteamTexture(tex: StorageTexture): void {
    this.steamTexNode.value = tex;
  }

  /**
   * The frame's look (the scene's record), the frame that seeds the grain, whether the steam is laid over, whether the finish is
   * on (off shows the plain light), and how far faded to black.
   */
  update(look: LookRecord, frame: { seed: number; steam: boolean; post: boolean; fade: number; width: number }): void {
    if (this.#finish.changed(look, frame.width)) this.#build(look, frame.width);
    this.#finish.update(look, frame.seed);
    this.#steamOn.value = frame.steam ? 1 : 0;
    this.#raw.value = frame.post ? 0 : 1;
    this.#fade.value = frame.fade;
  }

  /**
   * The light in the fog this frame: the light's place (the lamps' space) and intensity (W/sr, linear RGB; 0 for none), the fog's
   * extinction and anisotropy, the occluders' rows, and the eye: its place in the lamps' space and the matrix taking the camera's
   * view directions there; `reach` the metres a ray is marched at most (30 unless given).
   */
  setFog(f: { light: THREE.Vector3; intensity: THREE.Color; sigma: number; g: number; occ: [number, number]; eye: THREE.Vector3; viewToShot: THREE.Matrix4; projectionInverse: THREE.Matrix4; lamps?: boolean; reach?: number }): void {
    const u = this.#fog;
    u.light.value.copy(f.light);
    u.intensity.value.set(f.intensity.r, f.intensity.g, f.intensity.b);
    u.sigma.value = f.sigma;
    u.g.value = f.g;
    u.occ.value.set(f.occ[0], f.occ[1]);
    u.eye.value.copy(f.eye);
    u.viewToShot.value.copy(f.viewToShot);
    u.projInv.value.copy(f.projectionInverse);
    u.reach.value = f.reach ?? 30;
    // Marched while the point light is on, or while lamps of the table scatter (`lamps`): none otherwise, at no cost.
    u.steps.value = Math.max(f.intensity.r, f.intensity.g, f.intensity.b) > 1e-6 || f.lamps ? 12 : 0;
  }

  render(): void {
    this.pipeline.render();
  }

  dispose(): void {
    this.#finish.dispose();
    this.scenePass.dispose();
  }
}
