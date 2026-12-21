// The open's cook in a worker (sceneView.ts `cookOffPage`): a heavy scene's modifiers (a carved door's 49 Booleans) cooked on
// the page held it 2.6 to 2.9 s as it opened. The worker cooks the document with the scene view's own code and sends each object
// back as it is done; the views draw it as it lands. One cook at a time: a document opened meanwhile lets the last one go.
import type { Id } from "@3js-studio/scene";

import type { CookedObject } from "./cookMessage.ts";
import { waitBeforeDrawing } from "./settled.ts";
import { model } from "./studio.ts";

let worker: Worker | null = null;
let job = 0;
let running: Promise<void> = Promise.resolve();
let busy = false;

/** The cook under way, done: a picture or a render waits for it (settled.ts), so nothing is drawn without its objects. */
waitBeforeDrawing(() => running);

export function cookOffPage(objects: Id[], land: (id: Id, cooked: CookedObject) => void): Promise<void> {
  const mine = ++job;
  // Another document while one cooks: that cook is let go, at once.
  if (busy && worker) {
    worker.terminate();
    worker = null;
  }
  worker ??= new Worker(new URL("./cook.worker.ts", import.meta.url), { type: "module" });
  const w = worker;
  busy = true;
  running = new Promise<void>((done) => {
    const end = () => {
      if (mine === job) busy = false;
      done();
    };
    w.onmessage = (e: MessageEvent<{ job: number; id?: Id; cooked?: CookedObject; done?: boolean; error?: string }>) => {
      if (e.data.job !== mine) return;
      if (e.data.done) {
        if (e.data.error) console.error(`The open's cook stopped in its worker (what is left cooks on the page): ${e.data.error}`);
        return end();
      }
      if (e.data.id && e.data.cooked) land(e.data.id, e.data.cooked);
    };
    w.onerror = (e) => {
      console.error(`The open's cook stopped in its worker (what is left cooks on the page): ${e.message}`);
      worker = null;
      end();
    };
    w.postMessage({ job: mine, doc: model.doc, ids: objects });
  });
  return running;
}
