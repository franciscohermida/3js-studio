// The grain's noise drawn off the page's thread (lookNoise.ts): { w, h, frame, size } in, the noise's buffer out.
import { grainNoise } from "./lookNoise.ts";

self.onmessage = (e: MessageEvent<{ id: number; w: number; h: number; frame: number; size: number }>) => {
  const { id, w, h, frame, size } = e.data;
  const noise = grainNoise(w, h, frame, size);
  (self as unknown as Worker).postMessage({ id, noise }, [noise.buffer]);
};
