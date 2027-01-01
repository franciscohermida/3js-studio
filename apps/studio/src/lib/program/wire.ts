// How a render to do and a picture are laid out as bytes between the page and the local program: a u32 and
// so many bytes of JSON that say what follows, then the scene and its files, or the picture's planes.
import type { BoaRayFrame } from "@boxofapps/ray-wasm";

/** An animation's frames: from the first, every so many, so many of them. */
export interface JobFrames {
  from: number;
  every: number;
  count: number;
}

export interface JobInput {
  name: string;
  width: number;
  height: number;
  passes: number;
  depth: number;
  /** The denoiser's albedo and normals come with the last picture. */
  guides: boolean;
  /** boa-ray GPU was chosen by name: a graph it can't draw is magenta, where the scene would else be refused. */
  outright: boolean;
  notes: string[];
  /** Several frames of one scene, its changing values keyed; a single picture without. */
  frames?: JobFrames;
  by: "person" | "agent";
  /** The tab it is sent from, by the name that tab gives itself. */
  tab: string;
  /** Light baked into atlases, in place of a picture; `width` and `height` are then the first one's. */
  bake?: JobBake;
  /** How its pictures are finished: the page's own, given back with each of them, or once with a bake's light. */
  finish?: unknown;
  /** The scene: its text, or that text's bytes. */
  text: string | Uint8Array;
  /** A range's many as Blobs, which the browser keeps out of the page's memory. */
  files: { name: string; bytes: Uint8Array | Blob }[];
}

/** What is baked, as `boa-ray bake` reads it: atlases, the objects on them, and the lights that stay live. */
export interface JobBake {
  atlases: [number, number][];
  nodes: { name: string; atlas: number; channel: number }[];
  live: string[];
  /** How clean it is to be, as a share of the light. */
  noise: number;
}

/** An atlas's light, as a bake in the tab has it: RGB a texel, rows from v = 0 up, the directions along the page's axes. */
export interface AtlasLight {
  width: number;
  height: number;
  irradiance: Float32Array;
  direction: [Float32Array, Float32Array, Float32Array];
}

/** A frame as the program gives it: boa-ray's, with its number in the scene's time and how the page that sent it finishes it. */
export type ProgramFrame = BoaRayFrame & { frame: number; finish: unknown };

/** A Blob, so nothing is joined in the page: a scene's files can be hundreds of megabytes. */
export function jobBody({ text, files, ...says }: JobInput): Blob {
  const scene = (typeof text === "string" ? new TextEncoder().encode(text) : text) as Uint8Array<ArrayBuffer>;
  const head = new TextEncoder().encode(JSON.stringify({ ...says, scene: scene.length, files: files.map((f) => ({ name: f.name, bytes: f.bytes instanceof Blob ? f.bytes.size : f.bytes.length })) }));
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, head.length, true);
  return new Blob([size, head, scene, ...files.map((f) => f.bytes as Uint8Array<ArrayBuffer> | Blob)]);
}

export function pictureOf(bytes: ArrayBuffer): ProgramFrame {
  const size = new DataView(bytes).getUint32(0, true);
  const { width, height, passes, final, guides, half, frame, finish } = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, size))) as { width: number; height: number; passes: number; final: boolean; guides: boolean; half: boolean; frame: number; finish: unknown };
  let at = 4 + size;
  const plane = (channels: number) => {
    // An animation's frames are kept in half floats.
    const of = new (half ? Float16Array : Float32Array)(bytes, at, channels * width * height);
    at += of.byteLength;
    return of instanceof Float32Array ? of : new Float32Array(of);
  };
  const none = new Float32Array(0);
  return { width, height, passes, final, coarse: false, color: plane(3), alpha: plane(1), albedo: guides ? plane(3) : none, normal: guides ? plane(3) : none, clean: none, denoised: false, bitmap: null, frame, finish };
}

/** The light of a bake: a page's comes in half floats, its directions with +Z up as boa-ray has them. */
export function lightOf(bytes: ArrayBuffer): { passes: number; atlases: AtlasLight[] } {
  const size = new DataView(bytes).getUint32(0, true);
  const { passes, atlases } = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, size))) as { passes: number; atlases: [number, number][] };
  let at = 4 + size;
  return {
    passes,
    atlases: atlases.map(([width, height]) => {
      const image = () => {
        const half = new Float16Array(bytes, at, 3 * width * height);
        at += half.byteLength;
        return new Float32Array(half);
      };
      const turned = (d: Float32Array) => {
        for (let k = 1; k < d.length; k += 3) [d[k], d[k + 1]] = [d[k + 1]!, -d[k]!];
        return d;
      };
      return { width, height, irradiance: image(), direction: [turned(image()), turned(image()), turned(image())] };
    }),
  };
}
