// The look record (`@3js-studio/scene` look.ts) as TSL: its steps, written once, built here for both outputs (LookFinish: the
// real-time post's finish, and through LookImage the frame window's). Two steps are the record's numbers done two ways:
// - the bloom's blur: for the frame window three box blurs at full size (LookBoxBloomNode); for real time a
//   Gaussian of the very variance those make, down a chain of halved images so the widest costs no more than the narrowest
//   (LookBloomNode);
// - the grain: for the frame window numpy's own draws, given as a texture; for real time normal noise hashed per pixel, new each
//   frame, blurred as the frame window blurs it.
// Numbers change through uniforms; the record's shape (which steps run) rebuilds the shader.
import * as THREE from "three";
import { Node, NodeMaterial, NodeUpdateType, QuadMesh, RendererUtils, RenderTarget, type TextureNode } from "three/webgpu";
import { convertToTexture, exp, float, Fn, ivec2, log2, Loop, max, min, pow, screenCoordinate, screenSize, select, sqrt, texture, uniform, vec2, vec3, vec4, wgslFn } from "three/tsl";
import {
  boxBlurOf,
  type DisplayProfile,
  lookAfter,
  lookBefore,
  lookBloomSource,
  lookEncode,
  lookGrain,
  type LookMath,
  type LookParam,
  lookParams,
  type LookRecord,
  lookScale,
  type LookShape,
  lookShape,
  type Rgb3,
} from "@3js-studio/scene";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any;

/** The record's numbers as uniforms, one per parameter the built steps read. */
export class LookUniforms {
  readonly #u = new Map<LookParam, N>();
  readonly math: LookMath<N>;
  constructor() {
    const u = this.#u;
    this.math = {
      n: (v) => float(v),
      p: (name) => {
        let node = u.get(name);
        // A step built later (the bloom's chain is planned at its first frame) starts from the values already set.
        if (!node) u.set(name, (node = uniform(this.#last?.[name] ?? 0)));
        return node;
      },
      add: (a, b) => a.add(b),
      sub: (a, b) => a.sub(b),
      mul: (a, b) => a.mul(b),
      div: (a, b) => a.div(b),
      min: (a, b) => min(a, b),
      max: (a, b) => max(a, b),
      exp: (a) => exp(a),
      log2: (a) => log2(a),
      pow: (a, b) => pow(a, b),
      sqrt: (a) => sqrt(a),
      gt: (a, b) => a.greaterThan(b),
      sel: (c, a, b) => select(c, a, b),
      v: (a) => a.toVar(),
    };
  }
  #last: Record<LookParam, number> | null = null;
  update(params: Record<LookParam, number>): void {
    this.#last = params;
    for (const [name, node] of this.#u) node.value = params[name];
  }
}

const rgb = (c: N): Rgb3<N> => [c.x, c.y, c.z];
/** min and max without the typings' overloads (they take integer vectors too). */
const lo = min as N;
const hi = max as N;

// ---- The bloom -------------------------------------------------------------------------------------------------------

/**
 * Which way up a pass reads a render target, as checked against the frame window, each bloom size alone: the first
 * level reads the picture turned over, the levels after it read each other as drawn, the blurs' two passes each turn it (and
 * so cancel), and the screen reads a blurred level turned over. `unflip` asks for row `y` of what was drawn at last.y − y.
 */
const unflip = (at: N, last: N): N => ivec2(at.x, last.y.sub(at.y));

/** Taps each side of a blur at most: each size is blurred on the halved image where its sigma is 2 to 4 pixels. */
const MAX_RADIUS = 12;

interface BloomSize {
  share: N;
  weights: N[];
  /** The level's texel size in full-size pixels times its own size: full-size pixel coordinates over it give the level's uv. */
  scale: N;
  /** The level's size in texels. */
  texels: N;
  level: number;
  h: RenderTarget;
  v: RenderTarget;
  hMaterial: NodeMaterial;
  vMaterial: NodeMaterial;
  hSource: TextureNode;
}

/**
 * The look's bloom: the light above the threshold (lookBloomSource) from a picture, halved down a chain (each texel the mean
 * of four), each size blurred by a Gaussian on the level where its sigma is 2 to 4 texels, and the blurred levels read back
 * at full size, mixed by their shares. The variance the halving and the reading back add is taken out of each level's sigma,
 * so the whole is a Gaussian of the frame window's size.
 */
export class LookBloomNode extends Node {
  static get type(): string {
    return "LookBloomNode";
  }
  readonly source: TextureNode;
  readonly #math: LookMath<N>;
  readonly #shape: LookShape;
  readonly #levels: RenderTarget[] = [];
  readonly #down: NodeMaterial[] = [];
  readonly #downSize: N[] = [];
  readonly #sizes: BloomSize[];
  #sigmas: number[] = [];
  #planned = "";
  #quad = new QuadMesh(new NodeMaterial());
  #state: unknown;

  /** `source` is the linear picture: the first level takes it through the steps before the bloom, then its threshold. */
  constructor(source: TextureNode, math: LookMath<N>, shape: LookShape) {
    const count = shape.bloom;
    super("vec3");
    this.source = source;
    this.#math = math;
    this.#shape = shape;
    this.updateBeforeType = NodeUpdateType.FRAME;
    this.#sizes = Array.from({ length: count }, (_, k) => {
      const h = new RenderTarget(1, 1, { depthBuffer: false, type: THREE.HalfFloatType });
      const v = new RenderTarget(1, 1, { depthBuffer: false, type: THREE.HalfFloatType });
      h.texture.name = `LookBloom.h${k}`;
      v.texture.name = `LookBloom.v${k}`;
      const weights = Array.from({ length: MAX_RADIUS + 1 }, () => uniform(0));
      const hSource = texture(new THREE.Texture()) as unknown as TextureNode;
      const texels = uniform(new THREE.Vector2(1, 1));
      const size: BloomSize = { share: uniform(0), weights, scale: uniform(new THREE.Vector2(1, 1)), texels, level: 1, h, v, hMaterial: new NodeMaterial(), vMaterial: new NodeMaterial(), hSource };
      size.hMaterial.fragmentNode = this.#blur(hSource, texels, weights, [1, 0]);
      size.vMaterial.fragmentNode = this.#blur(texture(h.texture) as unknown as TextureNode, texels, weights, [0, 1]);
      return size;
    });
  }

  /** Each size's sigma (pixels at 1080 wide) and share. */
  setSizes(sizes: { sigma: number; weight: number }[]): void {
    this.#sigmas = sizes.map((s) => s.sigma);
    sizes.forEach((s, k) => this.#sizes[k] && (this.#sizes[k].share.value = s.weight));
  }

  /** A 1-D Gaussian across or down, from the weights' uniforms, the ends held at the edge texels. */
  #blur(src: TextureNode, texels: N, weights: N[], [dx, dy]: [number, number]): N {
    const p = ivec2(screenCoordinate.xy);
    const last = ivec2(texels).sub(1);
    let sum: N = vec3(0);
    for (let i = -MAX_RADIUS; i <= MAX_RADIUS; i++) {
      const at = hi(lo(p.add(ivec2(dx * i, dy * i)), last), ivec2(0, 0));
      sum = sum.add((src as N).load(unflip(at, last)).xyz.mul(weights[Math.abs(i)]));
    }
    return vec4(sum, 1);
  }

  /** A level from the one above: each texel the mean of four (the first from the source, through the bloom's threshold). */
  #downMaterial(level: number): NodeMaterial {
    const m = new NodeMaterial();
    const src = (level === 1 ? texture(this.source.value) : texture(this.#levels[level - 2]!.texture)) as N;
    if (level === 1) this.#downSource = src;
    const size = uniform(new THREE.Vector2(1, 1));
    this.#downSize[level - 1] = size;
    const p = ivec2(screenCoordinate.xy).mul(2);
    const last = ivec2(size).sub(1);
    let sum: N = vec3(0);
    for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
      const at = lo(p.add(ivec2(ox, oy)), last);
      const c = src.load(level === 1 ? unflip(at, last) : at).xyz;
      sum = sum.add(level === 1 ? vec3(...lookBloomSource(this.#math, lookBefore(this.#math, this.#shape, rgb(c)))) : c);
    }
    m.fragmentNode = vec4(sum.mul(0.25), 1);
    return m;
  }
  #downSource: N = null;

  /** Plans the levels and each size's Gaussian for a picture `w` × `h`. */
  #plan(w: number, h: number): void {
    const key = `${w} ${h} ${this.#sigmas.join(" ")}`;
    if (key === this.#planned) return;
    this.#planned = key;
    let deepest = 1;
    this.#sizes.forEach((size, k) => {
      const sigma = boxBlurOf((this.#sigmas[k] ?? 0) * lookScale(w)).sigma;
      const level = sigma > 0 ? Math.max(1, Math.floor(Math.log2(sigma / 2))) : 1;
      const area = 4 ** level;
      // Halving by means of 2^L adds (4^L − 1) / 12 of variance, reading back bilinearly 4^L / 6.
      const s2 = Math.max((sigma * sigma - (area - 1) / 12 - area / 6) / area, 0);
      const radius = Math.min(MAX_RADIUS, Math.ceil(3 * Math.sqrt(s2)));
      const g = Array.from({ length: MAX_RADIUS + 1 }, (_, i) => (i > radius ? 0 : s2 > 1e-4 ? Math.exp((-i * i) / (2 * s2)) : i === 0 ? 1 : 0));
      const total = g[0]! + 2 * g.slice(1).reduce((a, b) => a + b, 0);
      g.forEach((v, i) => (size.weights[i]!.value = v / total));
      size.level = level;
      deepest = Math.max(deepest, level);
    });
    for (let level = 1; level <= deepest; level++) {
      if (!this.#levels[level - 1]) {
        const rt = new RenderTarget(1, 1, { depthBuffer: false, type: THREE.HalfFloatType });
        rt.texture.name = `LookBloom.level${level}`;
        this.#levels[level - 1] = rt;
        this.#down[level - 1] = this.#downMaterial(level);
      }
      this.#levels[level - 1]!.setSize(Math.ceil(w / 2 ** level), Math.ceil(h / 2 ** level));
    }
    for (const size of this.#sizes) {
      const rt = this.#levels[size.level - 1]!;
      const [lw, lh] = [rt.width, rt.height];
      size.h.setSize(lw, lh);
      size.v.setSize(lw, lh);
      size.hSource.value = rt.texture;
      size.scale.value.set(1 / (2 ** size.level * lw), 1 / (2 ** size.level * lh));
      size.texels.value.set(lw, lh);
    }
    this.#deepest = deepest;
  }
  #deepest = 1;

  updateBefore(frame: N): boolean | undefined {
    const renderer = frame.renderer as never as { setRenderTarget(t: RenderTarget | null): void };
    const map = this.source.value as THREE.Texture & { image: { width: number; height: number } };
    const [w, h] = [map.image.width, map.image.height];
    this.#plan(w, h);
    if (this.#downSource) this.#downSource.value = map;
    this.#state = RendererUtils.resetRendererState(renderer as never, this.#state as never);
    const quad = this.#quad;
    let [pw, ph] = [w, h];
    for (let level = 1; level <= this.#deepest; level++) {
      this.#downSize[level - 1]!.value.set(pw, ph);
      const rt = this.#levels[level - 1]!;
      quad.material = this.#down[level - 1]!;
      renderer.setRenderTarget(rt);
      quad.render(renderer as never);
      [pw, ph] = [rt.width, rt.height];
    }
    for (const size of this.#sizes) {
      quad.material = size.hMaterial;
      renderer.setRenderTarget(size.h);
      quad.render(renderer as never);
      quad.material = size.vMaterial;
      renderer.setRenderTarget(size.v);
      quad.render(renderer as never);
    }
    RendererUtils.restoreRendererState(renderer as never, this.#state as never);
    return undefined;
  }

  override setup(builder: N): N {
    builder.getNodeProperties(this).sourceNode = this.source;
    let sum: N = vec3(0);
    for (const size of this.#sizes) {
      const uv = vec2(screenCoordinate.xy).mul(size.scale);
      // Read turned over (unflip's note).
      sum = sum.add(texture(size.v.texture, vec2(uv.x, float(1).sub(uv.y))).xyz.mul(size.share));
    }
    return sum;
  }

  override dispose(): void {
    for (const rt of this.#levels) rt.dispose();
    for (const m of this.#down) m.dispose();
    for (const s of this.#sizes) {
      s.h.dispose();
      s.v.dispose();
      s.hMaterial.dispose();
      s.vMaterial.dispose();
    }
    super.dispose();
  }
}

// ---- The grain ---------------------------------------------------------------------------------------------------------

/** Normal noise (mean 0, deviation 1) for a pixel and a frame: a PCG hash's two uniforms through Box and Muller. */
const gaussNoise = wgslFn(`
fn lookGaussNoise(p: vec2<i32>, frame: u32) -> f32 {
  var v = vec3<u32>(bitcast<u32>(p.x), bitcast<u32>(p.y), frame) * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> vec3<u32>(16u);
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  let u1 = (f32(v.x >> 8u) + 0.5) / 16777216.0;
  let u2 = f32(v.y >> 8u) / 16777216.0;
  return sqrt(-2.0 * log(u1)) * cos(6.283185307179586 * u2);
}`);

/** The 1-D kernel of three boxes of 2·radius + 1, as the frame window blurs the grain's noise (none at radius 0). */
function grainKernel(radius: number): number[] {
  let k = [1];
  if (!radius) return k;
  const box = Array.from({ length: 2 * radius + 1 }, () => 1 / (2 * radius + 1));
  for (let n = 0; n < 3; n++) {
    const next = new Array<number>(k.length + box.length - 1).fill(0);
    k.forEach((a, i) => box.forEach((b, j) => (next[i + j]! += a * b)));
    k = next;
  }
  return k;
}

/**
 * The grain's noise when the record's size blurs it (a frame wider than about 1200): drawn once a pixel into a texture, blurred
 * across into another, and down as it is read, by the frame window's kernel; deviation 1. Which way up the passes read their
 * textures doesn't matter to noise.
 */
class LookGrainNode extends Node {
  static get type(): string {
    return "LookGrainNode";
  }
  readonly #noise = new RenderTarget(1, 1, { depthBuffer: false, type: THREE.HalfFloatType });
  readonly #across = new RenderTarget(1, 1, { depthBuffer: false, type: THREE.HalfFloatType });
  readonly #noiseMaterial = new NodeMaterial();
  readonly #acrossMaterial = new NodeMaterial();
  readonly #last = uniform(new THREE.Vector2(0, 0));
  readonly #kernel: number[];
  #quad = new QuadMesh(new NodeMaterial());
  #state: unknown;
  #size = new THREE.Vector2();

  constructor(frame: N, kernel: number[]) {
    super("float");
    this.updateBeforeType = NodeUpdateType.FRAME;
    this.#kernel = kernel;
    const p = ivec2(screenCoordinate.xy);
    this.#noiseMaterial.fragmentNode = vec4((gaussNoise as N)({ p, frame }), 0, 0, 1);
    this.#acrossMaterial.fragmentNode = vec4(this.#sum(texture(this.#noise.texture) as N, [1, 0]), 0, 0, 1);
  }

  #sum(src: N, [dx, dy]: [number, number]): N {
    const p = ivec2(screenCoordinate.xy);
    const last = ivec2(this.#last);
    const r = (this.#kernel.length - 1) / 2;
    let n: N = float(0);
    for (let i = -r; i <= r; i++) n = n.add(src.load(hi(lo(p.add(ivec2(dx * i, dy * i)), last), ivec2(0, 0))).x.mul(this.#kernel[i + r]!));
    return n;
  }

  updateBefore(frame: N): boolean | undefined {
    const renderer = frame.renderer;
    renderer.getDrawingBufferSize(this.#size);
    const [w, h] = [this.#size.x, this.#size.y];
    if (this.#noise.width !== w || this.#noise.height !== h) {
      this.#noise.setSize(w, h);
      this.#across.setSize(w, h);
    }
    this.#last.value.set(w - 1, h - 1);
    this.#state = RendererUtils.resetRendererState(renderer, this.#state as never);
    this.#quad.material = this.#noiseMaterial;
    renderer.setRenderTarget(this.#noise);
    this.#quad.render(renderer);
    this.#quad.material = this.#acrossMaterial;
    renderer.setRenderTarget(this.#across);
    this.#quad.render(renderer);
    RendererUtils.restoreRendererState(renderer, this.#state as never);
    return undefined;
  }

  setup(): N {
    const norm = this.#kernel.reduce((a, w) => a + w * w, 0);
    return this.#sum(texture(this.#across.texture) as N, [0, 1]).div(norm);
  }

  dispose(): void {
    this.#noise.dispose();
    this.#across.dispose();
    this.#noiseMaterial.dispose();
    this.#acrossMaterial.dispose();
    super.dispose();
  }
}

/**
 * The look's bloom as the frame window does it: the light above the threshold at full size, and each size
 * blurred by three box blurs down and across (2·radius + 1 pixels, the ends held at the edge values, the radius
 * rounded halves to even by boxBlurOf), then mixed by its share. Exact to the float rounding of the sums (32 bits). For a frame, not a frame budget: a size of 60 at 1080 wide is 121 taps a pixel in each of six passes.
 */
export class LookBoxBloomNode extends Node {
  static get type(): string {
    return "LookBoxBloomNode";
  }
  readonly source: TextureNode;
  readonly #hot = new RenderTarget(1, 1, { depthBuffer: false, type: THREE.FloatType });
  readonly #ping = new RenderTarget(1, 1, { depthBuffer: false, type: THREE.FloatType });
  readonly #sizes: { rt: RenderTarget; share: N; radius: number }[];
  readonly #hotMaterial = new NodeMaterial();
  readonly #pass: Record<"down" | "across", { material: NodeMaterial; src: N; radius: N }>;
  readonly #last = uniform(new THREE.Vector2(0, 0));
  #sigmas: number[] = [];
  #quad = new QuadMesh(new NodeMaterial());
  #state: unknown;

  /** `source` is the linear picture: the steps before the bloom, then its threshold, make what is blurred. */
  constructor(source: TextureNode, math: LookMath<N>, shape: LookShape) {
    super("vec3");
    this.source = source;
    this.updateBeforeType = NodeUpdateType.FRAME;
    this.#sizes = Array.from({ length: shape.bloom }, () => ({ rt: new RenderTarget(1, 1, { depthBuffer: false, type: THREE.FloatType }), share: uniform(0), radius: 0 }));
    const src = texture(source.value) as N;
    this.#hotSource = src;
    this.#hotMaterial.fragmentNode = (Fn as N)(() => vec4(vec3(...lookBloomSource(math, lookBefore(math, shape, rgb(src.load(ivec2(screenCoordinate.xy)).xyz)))), 1))();
    const make = (dx: number, dy: number) => {
      const from = texture(new THREE.Texture()) as N;
      const radius = uniform(0, "int");
      const material = new NodeMaterial();
      material.fragmentNode = (Fn as N)(() => {
        const p = ivec2(screenCoordinate.xy);
        const last = ivec2(this.#last);
        const sum = vec3(0).toVar();
        (Loop as N)({ start: radius.negate(), end: radius, type: "int", condition: "<=" }, ({ i }: { i: N }) => {
          sum.addAssign(from.load(hi(lo(p.add(ivec2(i.mul(dx), i.mul(dy))), last), ivec2(0, 0))).xyz);
        });
        return vec4(sum.div(float(radius.mul(2).add(1))), 1);
      })();
      return { material, src: from, radius };
    };
    this.#pass = { down: make(0, 1), across: make(1, 0) };
  }
  #hotSource: N;

  /** Each size's sigma (pixels at 1080 wide) and share. */
  setSizes(sizes: { sigma: number; weight: number }[]): void {
    this.#sigmas = sizes.map((s) => s.sigma);
    sizes.forEach((s, k) => this.#sizes[k] && (this.#sizes[k].share.value = s.weight));
  }

  updateBefore(frame: N): boolean | undefined {
    const renderer = frame.renderer;
    const map = this.source.value as THREE.Texture & { image: { width: number; height: number } };
    const [w, h] = [map.image.width, map.image.height];
    for (const rt of [this.#hot, this.#ping, ...this.#sizes.map((s) => s.rt)]) if (rt.width !== w || rt.height !== h) rt.setSize(w, h);
    this.#last.value.set(w - 1, h - 1);
    this.#hotSource.value = map;
    this.#state = RendererUtils.resetRendererState(renderer, this.#state as never);
    const draw = (material: NodeMaterial, target: RenderTarget) => {
      this.#quad.material = material;
      renderer.setRenderTarget(target);
      this.#quad.render(renderer);
    };
    draw(this.#hotMaterial, this.#hot);
    this.#sizes.forEach((size, k) => {
      const radius = boxBlurOf((this.#sigmas[k] ?? 0) * lookScale(w)).radius;
      size.radius = radius;
      // The light itself under half a pixel; three boxes down then across otherwise, ending in the size's own.
      let from: RenderTarget = this.#hot;
      for (let n = 0; n < 3; n++)
        for (const [dir, to] of [["down", this.#ping], ["across", size.rt]] as const) {
          const pass = this.#pass[dir];
          pass.src.value = from.texture;
          pass.radius.value = radius;
          draw(pass.material, to);
          from = to;
        }
    });
    RendererUtils.restoreRendererState(renderer, this.#state as never);
    return undefined;
  }

  setup(builder: N): N {
    builder.getNodeProperties(this).sourceNode = this.source;
    const p = ivec2(screenCoordinate.xy);
    let sum: N = vec3(0);
    for (const size of this.#sizes) sum = sum.add((texture(size.rt.texture) as N).load(p).xyz.mul(size.share));
    return sum;
  }

  dispose(): void {
    for (const rt of [this.#hot, this.#ping, ...this.#sizes.map((s) => s.rt)]) rt.dispose();
    this.#hotMaterial.dispose();
    this.#pass.down.material.dispose();
    this.#pass.across.material.dispose();
    super.dispose();
  }
}

// ---- The finish ------------------------------------------------------------------------------------------------------

export interface LookFinishOptions {
  /** "chain" (real time: a Gaussian down halved images) or "box" (the frame window: three box blurs at full size). */
  bloom?: "chain" | "box";
  /** The linear picture as a texture already (the bloom's source); otherwise `color` is drawn into one when the bloom is on. */
  source?: TextureNode;
  /** The grain's noise, a texture of one value a pixel (mean 0, deviation 1), in place of noise drawn here. */
  noise?: TextureNode;
  /** "withGrain": the linear light is given out unencoded unless the grain needs it encoded (the frame window encodes to bytes itself). */
  encode?: "always" | "withGrain";
}

/**
 * The look's finish over a linear picture, `color` (a vec3 node). `node()` is the encoded picture with its grain, 0 to 1;
 * build it again whenever `changed()` says the record's shape or the grain's kernel did.
 */
export class LookFinish {
  readonly uniforms = new LookUniforms();
  readonly frame = uniform(0, "uint");
  #bloom: LookBloomNode | LookBoxBloomNode | null = null;
  #grain: LookGrainNode | null = null;
  #key = "";

  constructor(
    readonly color: N,
    readonly profile: DisplayProfile = "srgb",
    readonly options: LookFinishOptions = {},
  ) {}

  #keyOf(look: LookRecord, width: number): string {
    return `${JSON.stringify(lookShape(look))} ${look.grain.on ? boxBlurOf(look.grain.size * lookScale(width)).radius : 0}`;
  }

  /** Whether `node()` must be built again for this record and width. */
  changed(look: LookRecord, width: number): boolean {
    return this.#keyOf(look, width) !== this.#key;
  }

  /**
   * `around` takes the finished picture and the linear one as the finish read it, and gives the output (the page's own switches,
   * its fade); all in one function, so the linear picture is worked out once.
   */
  node(look: LookRecord, width: number, around: (finished: N, linear: N) => N = (f) => f): N {
    this.#key = this.#keyOf(look, width);
    const s: LookShape = lookShape(look);
    const o = this.uniforms.math;
    this.#bloom?.dispose();
    this.#grain?.dispose();
    // With the bloom, the linear picture is drawn once a frame into a texture that both it and the finish read (what makes the
    // picture, a page's fog and steam, can cost more than the whole finish); without, the finish works on it as it comes.
    const opt = this.options;
    const source = s.bloom ? (opt.source ?? (convertToTexture(vec4(this.color, 1), null, null, { type: THREE.FloatType }) as unknown as TextureNode)) : null;
    this.#bloom = source ? (opt.bloom === "box" ? new LookBoxBloomNode(source, o, s) : new LookBloomNode(source, o, s)) : null;
    const k = s.grain && !opt.noise ? grainKernel(boxBlurOf(look.grain.size * lookScale(width)).radius) : [1];
    // Unblurred (1080 wide), the grain is drawn where it is used; blurred, in passes of its own; or given.
    this.#grain = k.length > 1 ? new LookGrainNode(this.frame, k) : null;
    const encode = opt.encode !== "withGrain" || s.grain;
    const bloomNode = this.#bloom;
    const grainNode = this.#grain;
    return Fn(() => {
      const pixel = ivec2(screenCoordinate.xy);
      const linear = vec3(source ? (source as N).load(pixel).xyz : this.color).toVar();
      const before = lookBefore(o, s, rgb(linear));
      const bloom = bloomNode ? rgb((vec3 as N)(bloomNode).toVar()) : null;
      const uv = vec2(screenCoordinate.xy).sub(0.5).div(screenSize);
      let c = lookAfter(o, s, before, bloom, [uv.x, uv.y]);
      if (!encode) return around(vec3(...c), linear);
      c = lookEncode(o, this.profile, c);
      if (s.grain) c = lookGrain(o, c, opt.noise ? (opt.noise as N).load(pixel).x : (grainNode ?? (gaussNoise as N)({ p: pixel, frame: this.frame })));
      return around(vec3(...c).clamp(0, 1), linear);
    })();
  }

  /** The record's numbers for this frame; `frame` seeds the grain. */
  update(look: LookRecord, frame: number, previewStops = 0): void {
    this.uniforms.update(lookParams(look, previewStops));
    this.frame.value = frame >>> 0;
    this.#bloom?.setSizes(look.bloom.sizes.filter((s) => s.sigma > 0));
  }

  dispose(): void {
    this.#bloom?.dispose();
    this.#grain?.dispose();
  }
}

/** The plain encoding (no look), for a view of the raw light: sRGB. */
export const plainEncode = (c: N): N => {
  const o = new LookUniforms().math;
  return vec3(...lookEncode(o, "srgb", rgb(c))).clamp(0, 1);
};

