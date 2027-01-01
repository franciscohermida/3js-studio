// The objects this scene exposes to whoever places it (docs/hosts.md, "Scenes in scenes"): a name each, what kind of thing
// it is in the scene's own words, and a sentence. From the right click, Published Controls, a script or an agent, each a
// step to undo. What a placement elsewhere did to one is kept by its id, so a new name or a moved object loses nothing.
import { exposedAs, exposedObjects, exposeWrite, type Id, unexposeWrite } from "@3js-studio/scene";

import { sayInside } from "./inside.ts";
import { actions, model, selected } from "./studio.ts";

const nodesOf = (ids: readonly string[]): Id[] => ids.filter((id) => model.doc.nodes[id] && !model.doc.nodes[id]!.note);

/** Exposes nodes, or says more of ones exposed already; throws where a name won't do. */
export function expose(list: readonly { node: Id; name?: string; kind?: string; doc?: string }[]): void {
  const w = exposeWrite(model.doc, list);
  model.set(w.path, w.value, { label: list.length > 1 ? "Expose Objects" : "Expose Object" });
}
export function stopExposing(ids: readonly Id[]): void {
  const w = unexposeWrite(model.doc, ids);
  model.set(w.path, w.value, { label: "Stop Exposing" });
}

/** The selected nodes that are exposed, or that aren't. */
const chosen = (exposed: boolean) => nodesOf(selected.value).filter((id) => !!exposedAs(model.doc, id) === exposed);
export function exposeSelection(): void {
  const ids = chosen(false);
  if (!ids.length) return;
  expose(ids.map((node) => ({ node })));
  const names = ids.map((id) => exposedAs(model.doc, id)!.name);
  sayInside(`Exposed as ${names.join(", ")}: whoever places this scene can open it and move ${ids.length > 1 ? "them" : "it"}. Named in Utilities, Published Controls.`);
}
export function registerExposing(): void {
  actions.register("asset.expose", exposeSelection, () => chosen(false).length > 0);
  actions.register("asset.unexpose", () => stopExposing(chosen(true)), () => chosen(true).length > 0);
}
/** What this scene exposes, to read: each with its node's name, or none where it is gone. */
export const exposedHere = () => exposedObjects(model.doc).map((e) => ({ ...e, of: model.doc.nodes[e.node]?.name }));
