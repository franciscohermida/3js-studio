// The scene's shapes checked off the page's thread (checkScene.ts), which stops it by ending the worker.
import { checkShapes, type ShapesAsk } from "./shapes.ts";

self.onmessage = (e: MessageEvent<ShapesAsk>) => {
  let said = 0;
  try {
    const found = checkShapes(e.data, (share, doing) => {
      if (performance.now() - said < 100) return;
      said = performance.now();
      self.postMessage({ share, doing });
    });
    self.postMessage({ found });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
