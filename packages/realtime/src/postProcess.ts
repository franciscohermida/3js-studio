// The real-time post: the light in the fog and a volume's layer (litVolume.ts) laid over the picture, then the scene's look record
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
  int,
  max,
  min,
  mix,
  pass,
  screenUV,
  select,
  sin,
  texture,
  textureLoad,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import type { LookRecord } from "@3js-studio/scene";
import { type FogFrame, fogIsLit } from "./fog.ts";
import { fogPointGlow } from "./shaders/airShading.ts";
import type { LitAir } from "./litAir.ts";
import { LookFinish, plainEncode } from "./look.ts";

export interface RealtimePostOptions {
  /** A layer to lay over the picture: its light (rgb, linear) and the share of what is behind it that it lets through (a). */
  layer?: StorageTexture;
  /** The light in the fog (setFog): the lamp table (lampTexture.ts, or the water's) and the air its lamps shine through. */
  fog?: { lampTable: THREE.Texture; air: LitAir };
}

export class RealtimePostProcess {
  readonly pipeline: PostProcessing;
  private readonly scenePass: ReturnType<typeof pass>;

  readonly #layerOn = uniform(1.0);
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
    turn: uniform(new THREE.Matrix4()),
    projInv: uniform(new THREE.Matrix4()),
    occ: uniform(new THREE.Vector2()),
    reach: uniform(30),
    /** Steps along each ray: none while the light is off (the pass then costs nothing). */
    steps: uniform(0),
  };
  /** Steps along each ray while the fog is lit. */
  fogSteps = 12;

  constructor(renderer: WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera, { layer, fog }: RealtimePostOptions = {}) {
    this.scenePass = pass(scene, camera);
    const picture = this.scenePass.getTextureNode("output");
    // The light in the fog (a light inside even fog holding the eye: its glow gathering by its falloff, and the lamps'
    // shafts), along each pixel's ray to what it meets, at most `reach` metres.
    let fogLight: any = vec3(0);
    if (fog) {
      const f = this.#fog;
      const ndc = vec4(screenUV.x.mul(2).sub(1), float(1).sub(screenUV.y.mul(2)), 1, 1);
      const vd = f.projInv.mul(ndc);
      const dirView = vd.xyz.div(vd.w).normalize();
      const viewZ = this.scenePass.getViewZNode();
      const tMax = min(viewZ.div(min(dirView.z, -1e-4)), f.reach);
      const dir = f.turn.mul(vec4(dirView, 0)).xyz.normalize();
      const jitter = fract(sin(dot(screenUV, vec2(12.9898, 78.233))).mul(43758.5453));
      fogLight = fogPointGlow({ tab: textureLoad(fog.lampTable), o: f.eye, dir, tMax, L: f.light, I: f.intensity, sigma: f.sigma, g: f.g, occStart: int(f.occ.x), occCount: int(f.occ.y), mask: int(1).toUint(), steps: int(f.steps), jitter, seen: int(0).toUint(), ...fog.air.args() });
    }
    const sceneColor = vec4(picture.rgb.add(fogLight), 1.0);
    // The layer over the picture, scene · veil + light, in linear light. In a function with the scene's colour
    // held in a variable: read on both sides of the mix, it was worked out twice, its light in the fog with it.
    const over = layer && (texture(layer, screenUV) as unknown as ReturnType<typeof vec4>);
    this.#linear = Fn(() => {
      const base = sceneColor.rgb.toVar();
      return over ? mix(base, base.mul(over.w).add(over.xyz), this.#layerOn) : base;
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

  /**
   * The frame's look (the scene's record), the frame that seeds the grain, whether the layer is laid over, whether the finish is
   * on (off shows the plain light), and how far faded to black.
   */
  update(look: LookRecord, frame: { seed: number; layer?: boolean; post: boolean; fade: number; width: number }): void {
    if (this.#finish.changed(look, frame.width)) this.#build(look, frame.width);
    this.#finish.update(look, frame.seed);
    this.#layerOn.value = frame.layer ? 1 : 0;
    this.#raw.value = frame.post ? 0 : 1;
    this.#fade.value = frame.fade;
  }

  /** The light in the fog this frame. */
  setFog(f: FogFrame): void {
    const u = this.#fog;
    u.light.value.copy(f.light);
    u.intensity.value.set(f.intensity.r, f.intensity.g, f.intensity.b);
    u.sigma.value = f.sigma;
    u.g.value = f.g;
    u.occ.value.set(f.occ[0], f.occ[1]);
    u.eye.value.copy(f.eye.at);
    u.turn.value.copy(f.eye.turn);
    u.projInv.value.copy(f.eye.projectionInverse);
    u.reach.value = f.reach;
    u.steps.value = fogIsLit(f) ? this.fogSteps : 0;
  }

  render(): void {
    this.pipeline.render();
  }

  dispose(): void {
    this.#finish.dispose();
    this.scenePass.dispose();
  }
}
