// The WebGPU things under three's renderer: its device, a storage texture's own texture, and a texture passes write.
import * as THREE from "three";
import { type Storage3DTexture, StorageTexture, type WebGPURenderer } from "three/webgpu";

export function getWebGpuDevice(renderer: WebGPURenderer): GPUDevice {
  const backend = (renderer as unknown as { backend?: { device?: GPUDevice } }).backend;
  if (!backend?.device) throw new Error("The WebGPU renderer isn't started (no GPUDevice).");
  return backend.device;
}

/** The GPUTexture behind a three storage texture, made now if it isn't yet. */
export function gpuTextureOf(renderer: WebGPURenderer, tex: StorageTexture | Storage3DTexture): GPUTexture {
  const r = renderer as unknown as { initTexture?(t: THREE.Texture): void; backend: { get(o: object): { texture?: GPUTexture } } };
  let data = r.backend.get(tex);
  if (!data?.texture) {
    r.initTexture?.(tex);
    data = r.backend.get(tex);
  }
  if (!data?.texture) throw new Error("Couldn't make a storage texture.");
  return data.texture;
}

/** A half-float RGBA texture a pass writes and a material samples between its texels. */
export function storageTexture(w: number, h: number, wrap: THREE.Wrapping = THREE.ClampToEdgeWrapping): StorageTexture {
  const t = new StorageTexture(w, h);
  t.type = THREE.HalfFloatType;
  t.format = THREE.RGBAFormat;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = wrap;
  t.wrapT = wrap;
  t.generateMipmaps = false;
  return t;
}
