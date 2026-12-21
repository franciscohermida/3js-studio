// The open's cook off the page's thread (cookOffPage.ts): a document's objects evaluated by the scene view's own code
// (sceneView.ts `cookOnly`), each sent back as it is done, its arrays given away.
import type { Id, SceneDocument } from "@3js-studio/scene";
import { loadModifiers } from "@open-formats/three-modifiers";

import { SceneView } from "./sceneView.ts";

self.onmessage = async (e: MessageEvent<{ job: number; doc: SceneDocument; ids: Id[] }>) => {
  const { job, doc, ids } = e.data;
  const post = (message: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(message, transfer);
  try {
    await loadModifiers();
    const view = new SceneView(() => doc);
    view.cookOnly(ids, (id, cooked, transfer) => post({ job, id, cooked }, transfer));
    view.dispose();
    post({ job, done: true });
  } catch (error) {
    post({ job, done: true, error: error instanceof Error ? error.message : String(error) });
  }
};
