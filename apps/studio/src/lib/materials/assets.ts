// The images a scene's bitmaps show, kept outside the document by the SHA-256 of their bytes (a
// Bitmap map names one by `params.asset`): the document stays small JSON, the same image is kept
// once however many maps use it, and a saved .3js carries each under textures/. A shared scene carries them on R2
// (sync/roomFiles.ts): a peer sees a bitmap's map as grey until its image arrives.
import { shallowRef } from "vue";

export interface Asset {
  /** The file name it came with, for the Parameter Editor and saving. */
  name: string;
  type: string;
  bytes: Uint8Array;
}

const assets = new Map<string, Asset>();
/** Bumped when an asset arrives, so what draws it can look again. */
export const assetVersion = shallowRef(0);

async function hashOf(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Keeps an image; returns the key a Bitmap map names it by. */
export async function addAsset(name: string, type: string, bytes: Uint8Array): Promise<string> {
  const key = await hashOf(bytes);
  if (!assets.has(key)) {
    assets.set(key, { name, type, bytes });
    assetVersion.value++;
  }
  return key;
}

export const assetOf = (key: string) => assets.get(key);
export const allAssets = () => [...assets.entries()];

/** Drops what no map names any more (after opening a scene or starting a new one, files.ts). */
export function keepOnly(keys: Set<string>): void {
  for (const key of [...assets.keys()]) if (!keys.has(key)) assets.delete(key);
}
