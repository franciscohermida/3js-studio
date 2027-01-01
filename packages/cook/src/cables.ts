// A scene's cables laid with no editor open: for a script, an agent, a check, a scene made in Node. The surfaces are the cooker's,
// the same the studio's views draw; what a cable keeps is what the studio would have kept.
import { type Body, type CableLaid, cableBody, cableNow, cablesOf, cableStale, type Id, laidAmong, laidPath, layAmong, metresPerUnit, nodeBodies, type Path, reachOf, restMark, type SceneDocument, Body as SolidBody, write } from "@3js-studio/scene";
import * as THREE from "three";

import { AssetCooker, type CookHost } from "./cook.ts";
import { objectSpace } from "./space.ts";

export interface LaidCables {
  /** What each keeps now, as the writes of it. */
  writes: { path: Path; value: CableLaid }[];
  /** Those that lay as they should, and were left. */
  left: Id[];
  /** Those with an end nobody can place. */
  loose: Id[];
}

/** The surfaces a scene's cables can lie on, each node's cooked the first time it is asked for. */
export class CableRoom {
  readonly #cooker: AssetCooker;
  readonly #bodies = new Map<Id, Body[]>();
  readonly #k: number;
  readonly doc: SceneDocument;
  constructor(doc: SceneDocument, host: CookHost, within: readonly string[] = []) {
    this.doc = doc;
    this.#cooker = new AssetCooker(doc, host, within);
    this.#k = metresPerUnit(doc);
  }
  of(id: Id): Body[] {
    let own = this.#bodies.get(id);
    if (!own) {
      const metres = new THREE.Matrix4().makeScale(this.#k, this.#k, this.#k);
      const parts = this.#cooker.node(id).map(({ geometry }) => ({ positions: geometry.getAttribute("position").array as Float32Array, index: geometry.index?.array ?? null, matrix: metres.elements }));
      this.#bodies.set(id, (own = nodeBodies(id, parts, metres.clone().multiply(objectSpace(this.doc, id)).elements)));
    }
    return own;
  }
  dispose(): void {
    this.#cooker.dispose();
  }
}

/** Lays a scene's cables that need it, in their order, each on what is there and on those before it; `all` lays every one again. The document given has its cables' lines written into it. */
export function layCables(doc: SceneDocument, host: CookHost, { ids, all = false, within }: { ids?: readonly Id[]; all?: boolean; within?: readonly string[] } = {}): LaidCables {
  const room = new CableRoom(doc, host, within);
  const sceneOf = host.sceneOf?.bind(host);
  const out: LaidCables = { writes: [], left: [], loose: [] };
  try {
    for (const { id } of cablesOf(doc)) {
      if (ids && !ids.includes(id)) continue;
      const now = cableNow(doc, sceneOf, id);
      if (!now || now.waiting) {
        out.loose.push(id);
        continue;
      }
      const { solids, cables } = layAmong(doc, id);
      const bodies = (node: Id): Body[] => {
        if (!cables.includes(node)) return solids.includes(node) ? room.of(node) : [];
        const tube = cableBody(doc, node);
        return tube ? [new SolidBody(tube)] : [];
      };
      if (!all && !cableStale(doc, now, id, (node, back) => restsAt(bodies(node), back))) {
        out.left.push(id);
        continue;
      }
      const reach = reachOf(now.ask);
      const near = [...solids, ...cables].flatMap(bodies).filter((b) => reach.min.every((v, c) => b.box[c + 3]! >= v && b.box[c]! <= reach.max[c]!));
      const laid = laidAmong(doc, sceneOf, id, near);
      if (!laid) continue;
      const path = laidPath(doc, id);
      write(doc, path, laid);
      out.writes.push({ path, value: laid });
    }
  } finally {
    room.dispose();
  }
  return out;
}
/**
 * A document with every cable where its ends have it: itself, unless one was never laid, or its ends or settings are others than it
 * was laid by, as a placement's values make them. What one lies on isn't looked at: whoever moved that has the cable to settle.
 */
export function cablesLaid(doc: SceneDocument, host: CookHost, within?: readonly string[]): SceneDocument {
  const sceneOf = host.sceneOf?.bind(host);
  const ids = cablesOf(doc).flatMap(({ id }) => {
    const now = cableNow(doc, sceneOf, id);
    return now && !now.waiting && !now.gone.length && cableStale(doc, now, id) ? [id] : [];
  });
  if (!ids.length) return doc;
  // Their objects are this copy's own: the lines are written into them.
  const out: SceneDocument = { ...doc, objects: { ...doc.objects } };
  for (const id of ids) out.objects[doc.nodes[id]!.object!] = structuredClone(doc.objects[doc.nodes[id]!.object!]!);
  layCables(out, host, { ids, within });
  return out;
}
const restsAt = (bodies: readonly Body[], back: number[]): number[] | "gone" => (bodies.length ? restMark(bodies, back) : "gone");
