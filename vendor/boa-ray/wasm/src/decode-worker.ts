// Decodes a scene's pictures for the GPU renderer's worker, several at once (./gpu.ts's `decode`).
import init, { decode_picture } from "./wasm/boa_ray_wasm.js";

/** A picture's file and how its numbers are read, as the renderer's module gives it (EncodedPicture) */
export type Encoded = { path: string; space: number; gamma: number; bytes: Uint8Array<ArrayBuffer> };
export type Decoded = { width: number; height: number; float: boolean; pixels: Uint8Array<ArrayBuffer> };

let ready: Promise<unknown> | undefined;

self.onmessage = async (e: MessageEvent<Encoded>) => {
  const answer = (m: Decoded | null, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);
  try {
    await (ready ??= init());
    const { path, space, gamma, bytes } = e.data;
    const made = decode_picture(path, space, gamma, bytes);
    const { width, height, float } = made;
    const pixels = made.pixels as Uint8Array<ArrayBuffer>;
    made.free();
    answer({ width, height, float, pixels }, [pixels.buffer]);
  } catch {
    // The renderer decodes it itself, and says what is wrong with it
    answer(null);
  }
};
