// The look record's finish on a picture, on the GPU: what the frame window shows and saves. The same steps as the real-time post
// (LookFinish, look.ts), with the bloom blurred at full size (LookBoxBloomNode) and the grain's noise given (numpy's
// own draws, made off the page's thread by whoever calls). The picture is rendered into a float
// target and read back: the encoding to bytes stays the caller's, exact as boa-ray's command line writes them.
import * as THREE from "three";
import { NodeMaterial, QuadMesh, RenderTarget, type TextureNode, type WebGPURenderer } from "three/webgpu";
import { ivec2, screenCoordinate, texture, vec4 } from "three/tsl";
import { type DisplayProfile, type LookRecord, lookShape } from "@3js-studio/scene";
import { webgpuRenderer } from "@3js-studio/viewport";
import { LookFinish } from "./look.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

export interface LookImageResult {
  /** RGBA floats a pixel, rows from the top: linear light after every step, or with the grain on, the encoded picture with it. */
  color: Float32Array;
  encoded: boolean;
}

/** Lets go of a texture about to take a picture of another size: on the card it keeps its first one, and a larger picture came out as that in a corner. */
function fitted(texture: THREE.DataTexture, width: number, height: number) {
  if (texture.image.width !== width || texture.image.height !== height) texture.dispose();
}

export class LookImage {
  #renderer: WebGPURenderer | null = null;
  #ready: Promise<void> | null = null;
  readonly #input = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  readonly #noise = new THREE.DataTexture(new Float32Array(1), 1, 1, THREE.RedFormat, THREE.FloatType);
  readonly #target = new RenderTarget(1, 1, { depthBuffer: false, type: THREE.FloatType });
  readonly #quad = new QuadMesh(new NodeMaterial());
  #finish: LookFinish | null = null;
  #profile: DisplayProfile | null = null;

  async #init(): Promise<WebGPURenderer> {
    if (!this.#ready)
      this.#ready = (async () => {
        const canvas = document.createElement("canvas");
        [canvas.width, canvas.height] = [1, 1];
        const renderer = webgpuRenderer({ canvas, antialias: false });
        renderer.toneMapping = THREE.NoToneMapping;
        renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
        await renderer.init();
        this.#renderer = renderer;
      })();
    await this.#ready;
    return this.#renderer!;
  }

  /**
   * `color` linear RGB, 3 floats a pixel, rows from the top. `noise` the grain's noise for this frame and size (one value a pixel,
   * mean 0, deviation 1), needed when the record's grain is on; `previewStops` the window's Preview Exposure.
   */
  async finish(width: number, height: number, color: Float32Array, look: LookRecord, profile: DisplayProfile, noise: Float32Array | null, previewStops = 0, frame = 0): Promise<LookImageResult> {
    const renderer = await this.#init();
    const n = width * height;
    fitted(this.#input, width, height);
    const rgba = this.#input.image.data instanceof Float32Array && this.#input.image.data.length === 4 * n ? (this.#input.image.data as Float32Array) : new Float32Array(4 * n);
    for (let i = 0; i < n; i++) {
      rgba[4 * i] = color[3 * i]!;
      rgba[4 * i + 1] = color[3 * i + 1]!;
      rgba[4 * i + 2] = color[3 * i + 2]!;
      rgba[4 * i + 3] = 1;
    }
    this.#input.image = { data: rgba, width, height } as never;
    this.#input.needsUpdate = true;
    const s = lookShape(look);
    if (s.grain) {
      if (!noise || noise.length !== n) throw new Error("the grain is on: its noise for this frame and size is needed");
      fitted(this.#noise, width, height);
      this.#noise.image = { data: noise, width, height } as never;
      this.#noise.needsUpdate = true;
    }
    if (this.#target.width !== width || this.#target.height !== height) this.#target.setSize(width, height);
    // The shader is built again when the record's shape or the display changes, not with the size: a moving view's pictures change it often.
    if (!this.#finish || this.#finish.changed(look, width) || profile !== this.#profile) {
      this.#finish?.dispose();
      const input = texture(this.#input) as N;
      const finish = new LookFinish(input.load(ivec2(screenCoordinate.xy)).xyz, profile, { bloom: "box", source: input as TextureNode, noise: texture(this.#noise) as TextureNode, encode: "withGrain" });
      const material = new NodeMaterial();
      material.fragmentNode = vec4(finish.node(look, width), 1);
      (this.#quad.material as NodeMaterial).dispose();
      this.#quad.material = material;
      this.#finish = finish;
      this.#profile = profile;
    }
    this.#finish.update(look, frame, previewStops);
    renderer.setRenderTarget(this.#target);
    this.#quad.render(renderer);
    renderer.setRenderTarget(null);
    const out = (await renderer.readRenderTargetPixelsAsync(this.#target, 0, 0, width, height)) as Float32Array;
    return { color: out, encoded: s.grain };
  }

  dispose(): void {
    this.#finish?.dispose();
    this.#target.dispose();
    this.#input.dispose();
    this.#noise.dispose();
    this.#renderer?.dispose();
  }
}
