// Apply to Source: what a placement changed of the objects its scene exposes goes into that scene, as its next version
// beside the one placed, which stays as it was. This placement, and the others here that place the same version, then
// place the new one; scenes elsewhere keep the version they name. Asked first, with all of that said.
import { type Difference, differences, type Id, type ObjectChanges, placedIn, type SceneDocument, settled, withApplied } from "@3js-studio/scene";
import { shallowRef, watch } from "vue";

import { listAssets, nextVersion, writeNewAsset } from "./assets.ts";
import { placedHost } from "./generators.ts";
import { placedScenes, placedVersion } from "./generatorTypes.ts";
import { diskScene } from "./project/disk.ts";
import { model } from "./studio.ts";

export interface ApplyPlan {
  placement: Id;
  host: string;
  from: string;
  to: string;
  doc: SceneDocument;
  /** The placement as it was when this was worked out: what is done to it while the window is open isn't in it. */
  before: string;
  /** What is written, and what does nothing now and stays on the placement. */
  written: Difference[];
  left: ObjectChanges | undefined;
  /** The placement's values that went into the file with the pose, for it to give no more. */
  posed: string[];
  /** The other objects here that place this version, by the names of the nodes that show each. */
  others: { object: Id; names: string[] }[];
}
/** The one asked about in the window. */
export const applying = shallowRef<ApplyPlan | null>(null);

/** What applying a placement's changes would write and move; throws, saying why, where it can't. */
export async function planApply(placement: Id): Promise<ApplyPlan> {
  const node = model.doc.nodes[placement];
  const base = placedIn(model.doc, node);
  if (!base) throw new Error("That is no placed scene.");
  if (diskScene.value) throw new Error("The scene open is a file on the disk, and only that file is written: open the placed scene's own file, change it there and save it.");
  const [host, source] = [placedHost(), placedScenes.docOf(base.file)];
  if (!host || !source) throw new Error(`${base.file} hasn't been read.`);
  const { doc, applied, left, posed } = withApplied(source, placedScenes.docOf, base.changes ?? {}, base.values);
  if (!base.changes && !posed.length) throw new Error("Nothing is changed on it: it is as its file says.");
  if (!applied.length && !posed.length) throw new Error("Nothing it changed can go into its file: what they were is gone from it, or an input sets it.");
  // A file named outside a version folder (`desk.scene.json`) gets one of its own.
  const versioned = /(^|\/)v\d+\.scene\.json$/.test(base.file) ? base.file : `${base.file.replace(/\.scene\.json$/, "")}/v1.scene.json`;
  const to = nextVersion(versioned, await listAssets(host));
  const others = Object.values(model.doc.objects).flatMap((o) => (o.id !== node!.object && o.base.kind === "scene" && o.base.file === base.file ? [{ object: o.id, names: Object.values(model.doc.nodes).filter((n) => n.object === o.id).map((n) => n.name) }] : [])).filter((o) => o.names.length);
  const going = Object.fromEntries(applied.map((key) => [key, base.changes![key]!]));
  return { placement, before: JSON.stringify(base), host, from: base.file, to, doc, written: differences(source, placedScenes.docOf, going, base.values), left, posed, others };
}

/** A placed file's document, once it has been read. */
export function readScene(file: string): Promise<SceneDocument> {
  return new Promise((resolve, reject) => {
    let stop = () => {};
    const look = () => {
      const doc = placedScenes.docOf(file);
      if (doc) resolve(doc);
      return !!doc;
    };
    if (look()) return;
    const late = setTimeout(() => (stop(), reject(new Error(`${file} was written, but couldn't be read back.`))), 20_000);
    stop = watch(placedVersion, () => look() && (stop(), clearTimeout(late)));
  });
}

/** Writes the new version, and places it: here, and unless told not to where the version before was. One step to undo; the file stays. */
export async function applyToSource(plan: ApplyPlan, follow = true): Promise<string> {
  const same = () => JSON.stringify(placedIn(model.doc, model.doc.nodes[plan.placement])) === plan.before;
  if (!same()) throw new Error("The placement was changed since this was asked: nothing was written. Close this and apply again.");
  const written = await writeNewAsset(plan.host, plan.to, plan.doc);
  const doc = await readScene(plan.to);
  const object = model.doc.nodes[plan.placement]?.object;
  if (!object || !same()) throw new Error(`Saved ${written.path}, but the placement was changed meanwhile, so it was left as it is.`);
  const place = (id: Id, changes: ObjectChanges | undefined, posed: string[] = []) => {
    const base = structuredClone(model.doc.objects[id]!.base);
    if (base.kind !== "scene") return;
    base.file = plan.to;
    for (const key of posed) delete base.values?.[key];
    const kept = settled(doc, placedScenes.docOf, changes);
    if (kept) base.changes = kept;
    else delete base.changes;
    model.set(`object:${id}/base`, base);
  };
  model.transact("Apply to Source", () => {
    place(object, plan.left, plan.posed);
    if (follow)
      for (const o of plan.others) {
        const base = model.doc.objects[o.object]?.base;
        if (base?.kind === "scene" && base.file === plan.from) place(o.object, base.changes);
      }
  });
  return `Saved ${written.path} at ${written.at}.`;
}
