// The light of a .vrscene baked into lightmaps on the page's GPU, path traced: crates/boa-ray-gpu/src/bake.rs.
import { guarded, hasWebGpu, loaded } from "./gpu";
import { createLightmapDenoiser } from "./lightmap-denoise";
import { pack, type BoaRayFile } from "./renderer";
import { Baker, type BakeImages } from "./wasm/boa_ray_wasm.js";

export type BakeNode = {
  /** The object's Node in the .vrscene. */
  name: string;
  /** Its place in `atlases` (default 0). */
  atlas?: number;
  /** The UV channel its charts are on, as the .vrscene numbers them (default 2). No two charts may overlap. */
  channel?: number;
  /** Where its charts go in the atlas: scale u, scale v, offset u, offset v (default all of it). */
  rect?: [number, number, number, number];
  /**
   * Whether its back is meant to be seen (a sheet of paper, a leaf): nothing near it is then taken for hidden behind it.
   * Not said, a mesh whose edges all join has an inside, and any other is a wall or a floor.
   */
  open?: boolean;
};

export type BakeSpec = {
  atlases: { width: number; height: number }[];
  nodes: BakeNode[];
  /** Lights the page draws itself, by their name in the .vrscene: the lightmap has their bounces, not their own light. */
  live?: string[];
  /** The same for surfaces that glow by their material. */
  emissionLive?: boolean;
};

export type BakeOptions = {
  /** The most passes it takes (default 4096): in each, a path from every texel that still needs one, and as many from the lights. */
  passes?: number;
  /**
   * How clean each part has to be before denoising: it stops once its light is within this share of its own value (default
   * 0.1: 10%), so bright walls don't wait for a dark corner. The bake ends when every part is, or at `passes`. 0 takes every pass.
   */
  noise?: number;
  /** Denoise with OIDN's lightmap networks (default true). */
  denoise?: boolean;
  /** Texels round each chart that hold its light too, for filters to read (default 4). */
  padding?: number;
  /** Bounces a path may take (default 64). */
  maxDepth?: number;
  seed?: number;
  /** Directions with Y up, as three.js has them (default true); false gives the .vrscene's own axes. */
  yUp?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: BakeProgress) => void;
};

export type BakeProgress = {
  stage: "loading" | "tracing" | "denoising" | "finishing" | "done";
  passes: number;
  /** The passes it may take; it ends sooner when every part is clean. */
  of: number;
  /** What 9 parts in 10 are within, before denoising; not known before 64 passes. */
  noise?: number;
};

/** One atlas's light: RGB float images, 3 a texel, rows from v = 0 up (as a three.js DataTexture has them). */
export type BakedAtlas = {
  width: number;
  height: number;
  /** The irradiance on the surface, linear, in the scene's light units: three.js's `lightMap` as it is. */
  irradiance: Float32Array;
  /**
   * The light's mean direction for red, green and blue: x, y, z, longer the more it comes from one side. On a normal m
   * from a normal map, near the surface's own n, the irradiance is the stored one × (1 + 2 d·m) / (1 + 2 d·n), channel by
   * channel with its own d.
   */
  direction: [Float32Array, Float32Array, Float32Array];
  /** 0 empty, 1 baked, 2 filled from its neighbours (a chart's padding, and what lies hidden in other objects). */
  mask: Uint8Array;
};

export type Bake = { atlases: BakedAtlas[]; passes: number; noise?: number; warnings: string[]; adapter: string };

let weights: Promise<[Uint8Array, Uint8Array]> | null = null;

function lightmapWeights() {
  weights ??= Promise.all(
    [new URL("./wasm/oidn-rtlightmap-hdr.tza", import.meta.url), new URL("./wasm/oidn-rtlightmap-dir.tza", import.meta.url)].map(async (url) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`the lightmap denoiser's weights: HTTP ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    }),
  ) as Promise<[Uint8Array, Uint8Array]>;
  weights.catch(() => (weights = null));
  return weights;
}

/**
 * Bakes the light on `spec.nodes` into `spec.atlases`. `files` are the bitmaps and meshes the scene names, as for
 * BoaRayRenderer. Needs WebGPU, and a scene the GPU kernel takes; it fails otherwise, saying what it lacks. Aborting
 * `signal` rejects with its reason and frees the GPU.
 */
export async function bakeLight(vrscene: string, files: BoaRayFile[], spec: BakeSpec, options: BakeOptions = {}): Promise<Bake> {
  const { passes: most = 4096, noise: wanted = 0.1, denoise = true, padding = 4, maxDepth = 64, seed = 0, yUp = true, signal, onProgress } = options;
  if (!hasWebGpu()) throw new Error("the light bake needs WebGPU");
  let noise: number | undefined;
  let done = 0;
  const tell = (stage: BakeProgress["stage"]) => onProgress?.({ stage, passes: done, of: most, noise });
  tell("loading");
  signal?.throwIfAborted();
  await loaded();
  const { names, sizes, blob } = pack(files);
  const { nodes } = spec;
  const baker = await guarded(
    Baker.create(
      vrscene,
      names,
      Uint32Array.from(sizes),
      blob.slice(),
      Uint32Array.from(spec.atlases.flatMap((a) => [a.width, a.height])),
      nodes.map((n) => n.name),
      Uint32Array.from(nodes.flatMap((n) => [n.atlas ?? 0, n.channel ?? 2, n.open === undefined ? 0 : n.open ? 2 : 1])),
      Float32Array.from(nodes.flatMap((n) => n.rect ?? [1, 1, 0, 0])),
      spec.live ?? [],
      spec.emissionLive ?? false,
      maxDepth,
      seed,
    ),
  );
  const held: BakeImages[] = [];
  try {
    // A batch at a time, each about a fifth of a second, so the page stays alive and an abort is quick
    let batch = 1;
    // The passes it looks at its light after, to aim the next ones: 32, then each time they double
    let look = 32;
    while (done < most && !baker.finished()) {
      signal?.throwIfAborted();
      const n = Math.min(batch, Math.min(look, most) - done);
      const start = performance.now();
      baker.run(n);
      await guarded(baker.settle() as Promise<void>);
      done += n;
      const ms = (performance.now() - start) / n;
      batch = Math.min(Math.max(Math.round(200 / Math.max(ms, 0.1)), 1), batch * 4, 256);
      if (done === look) {
        noise = ((await guarded(baker.review(wanted) as Promise<number | undefined>)) as number | undefined) ?? noise;
        look *= 2;
      }
      tell("tracing");
    }
    const images = await guarded(baker.read() as Promise<BakeImages>);
    held.push(images);
    if (denoise) {
      tell("denoising");
      const denoiser = await createLightmapDenoiser(...(await lightmapWeights()));
      try {
        for (const [k, { width, height }] of spec.atlases.entries())
          for (let image = 0; image < 4; image++) {
            signal?.throwIfAborted();
            images.denoised(image, k, await denoiser.run(width, height, images.to_denoise(image, k), image > 0));
          }
      } finally {
        denoiser.dispose();
      }
    }
    tell("finishing");
    baker.finish(images, padding);
    const turned = (d: Float32Array) => {
      if (yUp)
        for (let i = 0; i < d.length; i += 3) {
          const y = d[i + 1]!;
          d[i + 1] = d[i + 2]!;
          d[i + 2] = -y;
        }
      return d;
    };
    const atlases = spec.atlases.map(({ width, height }, k) => ({
      width,
      height,
      irradiance: images.image(0, k),
      direction: [1, 2, 3].map((image) => turned(images.image(image, k))) as BakedAtlas["direction"],
      mask: images.mask(k),
    }));
    tell("done");
    return { atlases, passes: done, noise, warnings: baker.warnings().split("\n").filter(Boolean), adapter: baker.adapter() };
  } finally {
    for (const h of held) h.free();
    baker.free();
  }
}
